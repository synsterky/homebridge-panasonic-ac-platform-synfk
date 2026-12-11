import { Logger } from 'homebridge';
import { inspect } from 'node:util';

// Secrets shorter than this are not redacted, to avoid mangling unrelated log text.
const MIN_SECRET_LENGTH = 6;

// Values of these keys are replaced in JSON, query string and form encoded text. The key and value may be
// wrapped in backslash-escaped quotes when a request body was serialized into another JSON string; a quoted
// value may itself contain escape sequences. Registered secrets (addSecret) are the primary protection,
// this is the backstop for secrets the logger was never told about.
const SECRET_KEYS
  = 'access_token|refresh_token|id_token|password|code_verifier|client_secret|_csrf|wresult|wctx' + '|authorization|x-user-authorization-v2|cookie|set-cookie';
const SECRET_KEY_VALUE = new RegExp(
  String.raw`((?:(?<!\\)\\*["'\x60])?(?:${SECRET_KEYS})(?:\\*["'\x60])?\s*[:=]\s*)(`
    // Backslash-escaped quote run (\", \\\"): ends only at the same quote with exactly the same number of
    // backslashes, so the more deeply escaped quotes of a nested value don't end it early. A value that ends in a
    // backslash has no such close (the quote follows the escaped backslashes), so it is redacted to the end of the text.
    + String.raw`(\\+)(["'\x60])(?:(?!(?<!\\)\3\4)[^])*(?:(?<!\\)\3\4|$)`
    // Plain quoted value: ends only at the quote that opened it, escape sequences allowed inside. util.inspect
    // switches to backticks for strings that contain both kinds of quote.
    + String.raw`|"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|\x60(?:\\[^]|[^\x60\\])*\x60`
    + String.raw`|[^\s,&}"'\x60]+)`,
  'gi',
);
// Hidden login form fields in logged HTML: <input type="hidden" name="wresult" value="...">
const HIDDEN_FIELD = /(name=\\?["']?(?:wresult|wctx|_csrf)\\?["']?[^>]*?value=)(\\?["'][^"']*["'])/gi;
// OAuth authorization code in redirect URLs (single use, but still a credential)
const QUERY_CODE = /([?&]code=)[^&\s"'\\]+/gi;
const BEARER = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;

/**
 * Decorates the Homebridge logger to only log debug messages when debug mode is enabled.
 * All messages are scrubbed of credentials and tokens before they reach the Homebridge log, because
 * users are asked to share debug logs when reporting problems.
 */
export default class PanasonicPlatformLogger {
  private readonly secrets = new Set<string>();

  constructor(
    private readonly logger: Logger,
    private readonly logsLevel: number,
  ) {}

  /** Registers a value (password, token, ...) that must never appear in the log. */
  addSecret(secret: string | null | undefined) {
    if (!secret || secret.length < MIN_SECRET_LENGTH) {
      return;
    }
    // Also the forms the secret takes inside logged JSON (escaped once to three times) and in form/query strings.
    const escapedOnce = JSON.stringify(secret).slice(1, -1);
    const escapedTwice = JSON.stringify(escapedOnce).slice(1, -1);
    const escapedThrice = JSON.stringify(escapedTwice).slice(1, -1);
    for (const form of [secret, escapedOnce, escapedTwice, escapedThrice, encodeURIComponent(secret)]) {
      this.secrets.add(form);
    }
  }

  debug(...messages: any[]) {
    if (this.logsLevel === 2) {
      for (let i = 0; i < messages.length; i++) {
        this.logger.debug(this.redact(messages[i]));
      }
    }
  }

  info(...messages: any[]) {
    for (let i = 0; i < messages.length; i++) {
      this.logger.info(this.redact(messages[i]));
    }
  }

  warn(...messages: any[]) {
    for (let i = 0; i < messages.length; i++) {
      this.logger.warn(this.redact(messages[i]));
    }
  }

  error(...messages: any[]) {
    for (let i = 0; i < messages.length; i++) {
      this.logger.error(this.redact(messages[i]));
    }
  }

  private redact(message: any): string {
    let text = typeof message === 'string' ? message : inspect(message, { depth: 6, breakLength: Infinity });
    for (const secret of this.secrets) {
      text = text.split(secret).join('[redacted]');
    }
    // Bearer first: otherwise the key pattern takes "Bearer" for the value of an Authorization header
    return text
      .replace(BEARER, '$1[redacted]')
      .replace(SECRET_KEY_VALUE, '$1[redacted]')
      .replace(HIDDEN_FIELD, '$1"[redacted]"')
      .replace(QUERY_CODE, '$1[redacted]');
  }
}

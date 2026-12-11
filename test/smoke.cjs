const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { resolve, dirname, join } = require('node:path');
const { test } = require('node:test');
const { setImmediate } = require('node:timers/promises');

test('Homebridge discovers a Comfort Cloud unit, reads its status and sends a control update', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pluginEntry = require.resolve(process.env.PANASONIC_PLUGIN_PATH || '../');
  const axios = createRequire(pluginEntry)('axios');
  const homebridgeEntry = process.env.HOMEBRIDGE_ENTRY || require.resolve('homebridge');
  const { HomebridgeAPI } = require(join(dirname(resolve(homebridgeEntry)), 'api.js'));
  const device = { deviceGuid: 'fixture-unit', deviceName: 'Fixture AC', deviceModuleNumber: 'Fixture Model' };
  const status = { parameters: { operate: 1, insideTemperature: 24, outTemperature: 30, temperatureSet: 22, operationMode: 2 } };
  const response = (data, headers = {}) => ({ data, headers, status: headers.location ? 302 : 200 });
  const replies = [
    ['get', 'https://play.google.com/store/apps/details?id=com.panasonic.ACCsmart&hl=en', response('<script>["5.1.1"]</script>')],
    ['get', 'https://itunes.apple.com/lookup?id=1348640525', response({ results: [{ version: '5.1.2' }] })],
    ['get', 'https://authglb.digital.panasonic.com/authorize', response('', { location: '/start?state=fixture' })],
    ['get', 'https://authglb.digital.panasonic.com/start?state=fixture', response('', { 'set-cookie': ['_csrf=fixture; Path=/'] })],
    ['post', 'https://authglb.digital.panasonic.com/usernamepassword/login', response('<input type="hidden" name="wresult" value="fixture">')],
    ['post', 'https://authglb.digital.panasonic.com/login/callback', response('', { location: '/finish' })],
    ['get', 'https://authglb.digital.panasonic.com/finish', response('', { location: 'panasonic-iot-cfc://callback?code=fixture' })],
    ['post', 'https://authglb.digital.panasonic.com/oauth/token', response({ access_token: 'fixture-token', refresh_token: 'fixture-refresh' })],
    ['post', 'https://accsmart.panasonic.com/auth/v2/login', { status: 401, data: { code: 4106 } }],
    ['post', 'https://accsmart.panasonic.com/auth/v2/login', response({ clientId: 'fixture-client' })],
    ['get', 'https://accsmart.panasonic.com/device/group', response({ groupList: [{ deviceList: [device] }] })],
    ['get', 'https://accsmart.panasonic.com/deviceStatus/now/fixture-unit', response(status)],
    ['post', 'https://accsmart.panasonic.com/deviceStatus/control', response({})],
  ];
  const requests = [];
  const errors = [];
  const originalAdapter = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = originalAdapter; });
  axios.defaults.adapter = async (config) => {
    requests.push(config);
    const reply = replies.shift();
    if (!reply || config.method !== reply[0] || config.url !== reply[1]) {
      errors.push(`Unexpected request: ${config.method} ${config.url}`);
      throw new Error(errors.at(-1));
    }
    const result = { ...reply[2], config };
    if (result.status >= 400) {
      throw new axios.AxiosError(`Request failed with status code ${result.status}`, 'ERR_BAD_REQUEST', config, undefined, result);
    }
    return result;
  };

  const api = new HomebridgeAPI();
  const platformRegistration = once(api, 'registerPlatform');
  require(pluginEntry)(api);
  const [platformName, Platform] = await platformRegistration;
  assert.equal(platformName, 'Panasonic AC Platform');
  const logs = [];
  const logger = { info: message => logs.push(message), debug: message => logs.push(message), error: message => errors.push(message) };
  const platform = new Platform(logger, {
    email: 'fixture@example.invalid',
    password: 'fixture-password',
    logsLevel: 2,
    devices: [{ name: device.deviceGuid, refreshWhenOn: 0, refreshWhenOff: 0 }],
  }, api);

  let accessories;
  api.once('registerPlatformAccessories', registered => { accessories = registered; });
  api.signalFinished();
  // The Axios adapter answers in-process. Let the startup promise chain settle.
  await setImmediate();
  assert.deepEqual(errors, []);
  assert.equal(accessories?.length, 1);
  const [accessory] = accessories;
  assert.equal(accessory.UUID, api.hap.uuid.generate(device.deviceGuid));
  const { Characteristic, Service } = api.hap;
  const heaterCooler = accessory.getService(Service.HeaterCooler);
  const active = heaterCooler.getCharacteristic(Characteristic.Active);
  assert.equal(active.value, Characteristic.Active.ACTIVE);
  assert.equal(heaterCooler.getCharacteristic(Characteristic.CurrentTemperature).value, 24);

  await active.handleSetRequest(Characteristic.Active.INACTIVE);
  t.mock.timers.tick(2500);
  await setImmediate();
  assert.deepEqual(errors, []);
  assert.equal(replies.length, 0);
  assert.equal(JSON.parse(requests[4].data)._csrf, 'fixture');
  assert.equal(requests[5].data, 'wresult=fixture');
  assert.equal(JSON.parse(requests[7].data).code, 'fixture');
  assert.equal(requests[8].headers.get('X-APP-VERSION'), '5.1.1');
  assert.equal(requests[9].headers.get('X-APP-VERSION'), '5.1.2');
  assert.equal(requests[10].headers.get('X-APP-VERSION'), '5.1.2');
  assert.equal(requests[10].headers.get('X-User-Authorization-V2'), 'Bearer fixture-token');
  assert.equal(requests[10].headers.get('X-Client-Id'), 'fixture-client');
  assert.doesNotMatch(logs.join('\n'), /fixture-(?:password|token|refresh)/);
  assert.deepEqual(JSON.parse(requests.at(-1).data), { deviceGuid: device.deviceGuid, parameters: { operate: 0 } });

  platform.configureAccessory(accessory);
  const cacheUpdate = once(api, 'updatePlatformAccessories');
  replies.push(
    ['get', 'https://accsmart.panasonic.com/device/group', response({ groupList: [{ deviceList: [device] }] })],
    ['get', 'https://accsmart.panasonic.com/deviceStatus/now/fixture-unit', response(status)],
  );
  await platform.discoverDevices();
  assert.equal(api.listenerCount('updatePlatformAccessories'), 0);
  assert.deepEqual(await cacheUpdate, [[accessory]]);
  assert.deepEqual(errors, []);
  assert.equal(replies.length, 0);
});

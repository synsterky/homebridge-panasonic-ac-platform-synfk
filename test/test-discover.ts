import type { API, Logger } from 'homebridge';
import { dirname, join } from 'node:path';
import PanasonicPlatform from '../src/platform';
import config from './config';

const { HomebridgeAPI } = require(join(dirname(require.resolve('homebridge')), 'api.js')) as {
  HomebridgeAPI: new () => API;
};

// we are abusing console as logger here
const platform = new PanasonicPlatform(
  console as unknown as Logger,
  config,
  new HomebridgeAPI,
);
platform.configurePlugin();

import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/lib/logger.js';
import { createApp } from '../src/app.js';

/** Build a fresh app for one test file, with test-friendly defaults. */
export function buildTestApp({ envOverrides = {}, rateLimitOptions } = {}) {
  const env = loadEnv({ NODE_ENV: 'test', ...envOverrides });
  const logger = createLogger(env);
  return createApp({ env, logger, rateLimitOptions });
}

import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/lib/logger.js';
import { createApp } from '../src/app.js';
import { createMemoryMailer } from '../src/lib/mailer.js';
import { createRealtime } from '../src/realtime/index.js';

/** The web app's origin in tests: state-changing requests must send it (CSRF check). */
export const ORIGIN = 'http://localhost:5173';

/** Build a fresh app for one test file, with test-friendly defaults. */
export function buildTestApp({
  envOverrides = {},
  rateLimitOptions,
  authLimits,
  clock,
  realtimeOptions,
} = {}) {
  const env = loadEnv({ NODE_ENV: 'test', BCRYPT_ROUNDS: '4', ...envOverrides });
  const logger = createLogger(env);
  // Auth limits are high by default so the many logins in tests don't hit 429.
  const realtime = createRealtime({ env, logger, ...realtimeOptions });
  const mailer = createMemoryMailer(); // tests read sent emails from mailer.outbox
  const app = createApp({
    env,
    logger,
    mailer,
    clock,
    realtime,
    rateLimitOptions,
    authLimits: authLimits ?? { auth: 1000, refresh: 1000, perAccount: 1000 },
  });
  return { app, env, mailer, realtime };
}

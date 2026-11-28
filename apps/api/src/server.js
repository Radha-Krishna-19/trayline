import { loadEnv } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { createApp } from './app.js';

// Entry point: load config → build the app → listen on a port.
// Kept tiny on purpose; all the real setup lives in app.js (which tests can import).

const env = loadEnv();
const logger = createLogger(env);
const app = createApp({ env, logger });

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API listening');
});

// Graceful shutdown: on Ctrl+C or when Render stops the app, finish in-flight
// requests, then exit. Force-exit if that takes longer than 10 s.
function shutdown(signal) {
  logger.info({ signal }, 'Shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// A promise rejected with no .catch() anywhere = a bug. Log it and crash, so the
// platform restarts us in a clean state instead of running half-broken.
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});

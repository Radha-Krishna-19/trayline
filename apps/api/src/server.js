import { loadEnv } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { connectDb, disconnectDb } from './db/connect.js';
import { createApp } from './app.js';
import { createRealtime } from './realtime/index.js';

// Entry point: load config → connect to the database → build the app → listen on a port.
// Kept tiny on purpose; all the real setup lives in app.js (which tests can import).

const env = loadEnv();
const logger = createLogger(env);

try {
  await connectDb(env.MONGODB_URI, logger);
} catch (err) {
  // Most common cause on Atlas: this machine's IP isn't on the Network Access list.
  logger.fatal({ err: { name: err.name, message: err.message } }, 'Could not connect to MongoDB');
  process.exit(1);
}

const realtime = createRealtime({ env, logger });
const app = createApp({ env, logger, realtime });

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API listening');
});

realtime.attach(server); // WebSockets share the HTTP port

// Graceful shutdown: on Ctrl+C or when Render stops the app, stop taking new
// requests, finish in-flight ones, close the DB, then exit. Force-exit after 10 s.
async function shutdown(signal) {
  logger.info({ signal }, 'Shutting down');
  setTimeout(() => process.exit(1), 10_000).unref();
  await realtime.close(); // closes live connections and the HTTP server
  await disconnectDb();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// A promise rejected with no .catch() anywhere = a bug. Log it and crash, so the
// platform restarts us in a clean state instead of running half-broken.
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});

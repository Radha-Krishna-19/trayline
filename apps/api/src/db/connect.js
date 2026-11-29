import mongoose from 'mongoose';

// Global Mongoose settings, applied once before any model is used.
// strictQuery: filters on fields that aren't in the schema are dropped, not sent to MongoDB.
mongoose.set('strictQuery', true);

/**
 * Connect to MongoDB. The server only starts listening AFTER this succeeds,
 * so it never accepts requests it can't serve.
 *
 * @param {string} uri connection string (never log it: it contains the password)
 * @param {import('pino').Logger} logger
 */
export async function connectDb(uri, logger) {
  mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10_000, // give up after 10 s instead of hanging forever
  });

  const { host, name } = mongoose.connection;
  logger.info({ host, db: name }, 'MongoDB connected');
}

export async function disconnectDb() {
  await mongoose.disconnect();
}

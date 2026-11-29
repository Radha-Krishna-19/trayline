// Fill the DEVELOPMENT database with demo data.
//   npm run seed            → only if the database has no orgs yet
//   npm run seed -- --reset → wipe orgs/vendors/menu items, then seed again
// Refuses to run in production, no matter what.
import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/lib/logger.js';
import { connectDb, disconnectDb } from '../src/db/connect.js';
import { Org } from '../src/models/index.js';
import { seedDemoData, clearDemoData } from '../src/db/seedDemoData.js';

const env = loadEnv();
const logger = createLogger(env);

if (env.NODE_ENV === 'production') {
  logger.fatal('Refusing to seed a production database');
  process.exit(1);
}

const reset = process.argv.includes('--reset');

try {
  await connectDb(env.MONGODB_URI, logger);

  if (reset) {
    await clearDemoData();
    logger.info('Cleared existing demo data');
  } else if (await Org.countDocuments({})) {
    logger.warn('Database already has orgs. Run "npm run seed -- --reset" to start fresh.');
    process.exitCode = 1;
  }

  if (!process.exitCode) {
    const counts = await seedDemoData();
    logger.info(counts, 'Seeded demo data');
  }
} catch (err) {
  logger.fatal({ err: { name: err.name, message: err.message } }, 'Seeding failed');
  process.exitCode = 1;
} finally {
  await disconnectDb();
}

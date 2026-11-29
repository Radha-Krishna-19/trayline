// Local MongoDB for DEVELOPMENT: no Atlas, no IP allow-list, works offline.
//   npm run db:local     (leave it running in its own terminal; Ctrl+C to stop)
// Then in apps/api/.env:
//   MONGODB_URI=mongodb://127.0.0.1:27018/trayline?replicaSet=rs0
//
// It reuses the MongoDB binary already downloaded for the tests, runs as a
// one-node replica set (so transactions work, like Atlas), and KEEPS its data
// in apps/api/.data/mongo between runs (that folder is gitignored).
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const PORT = 27018; // not the default 27017, so it can't clash with another MongoDB install
const dbPath = fileURLToPath(new URL('../.data/mongo', import.meta.url));
// The binary the tests already downloaded (repo-root node_modules cache), so nothing new downloads.
const downloadDir = fileURLToPath(
  new URL('../../../node_modules/.cache/mongodb-memory-server', import.meta.url),
);
mkdirSync(dbPath, { recursive: true });

const replSet = await MongoMemoryReplSet.create({
  binary: { downloadDir },
  replSet: { name: 'rs0', count: 1, storageEngine: 'wiredTiger' },
  instanceOpts: [{ port: PORT, dbPath }],
});

// eslint-disable-next-line no-console -- a dev tool talking to the developer
console.log(`Local MongoDB running. Data kept in ${dbPath}
Use in apps/api/.env:
  MONGODB_URI=mongodb://127.0.0.1:${PORT}/trayline?replicaSet=rs0
Press Ctrl+C to stop.`);

async function stop() {
  await replSet.stop({ doCleanup: false }); // false = keep the data folder
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

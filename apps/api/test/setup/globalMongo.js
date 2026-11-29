// Vitest global setup: starts ONE in-memory MongoDB for the whole test run.
// It's a replica set (not a single server) because MongoDB transactions,
// needed for race-safe checkout in Phase 6, only work on replica sets.
// Tests never touch Atlas.
import { MongoMemoryReplSet } from 'mongodb-memory-server';

/** @param {import('vitest/node').TestProject} project */
export default async function setup(project) {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  project.provide('mongoUri', replSet.getUri());

  return async () => {
    await replSet.stop();
  };
}

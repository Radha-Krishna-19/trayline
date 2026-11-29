// Per-test-file database helper. Each test FILE gets its own empty database
// (random name) on the shared in-memory server, so files can run in parallel
// without seeing each other's data.
import { inject, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';

export function useTestDb() {
  beforeAll(async () => {
    await mongoose.connect(inject('mongoUri'), { dbName: `test_${randomUUID().slice(0, 8)}` });
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
}

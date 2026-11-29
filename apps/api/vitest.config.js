import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/setup/globalMongo.js'],
    // The first run downloads a MongoDB binary (~100 MB), which can be slow.
    hookTimeout: 120_000,
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    testTimeout: 20000,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://sw:sw@localhost:5432/storywriter_test',
      APP_SECRET: 'test-secret-that-is-long-enough-for-testing-0123456789',
      COOKIE_SECURE: 'false',
      LOG_LEVEL: 'silent',
    },
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false, // all test files share one database
    testTimeout: 30000,
    env: {
      DATABASE_URL: 'postgres://lastseat:lastseat@localhost:5432/lastseat_test',
      JWT_SECRET: 'test-secret-not-for-production',
    },
  },
});
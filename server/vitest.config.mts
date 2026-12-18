import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false, // all test files share one database
    testTimeout: 30000,
    env: {
      DATABASE_URL: 'postgres://lastseat:lastseat@localhost:5432/lastseat_test',
      REDIS_URL: 'redis://localhost:6379/1', // database 1, separate from dev
      HOLD_TTL_SECONDS: '600',
      JWT_SECRET: 'test-secret-not-for-production',
      RATE_LIMIT_DISABLED: 'true', // disable rate limiting for tests
      SMTP_HOST: 'localhost',
      SMTP_PORT: '1025',
    },
  },
});
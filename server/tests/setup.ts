import { afterAll } from 'vitest';
import { pool } from '../src/db/pool';
import { redis } from '../src/redis/client';

// Safety guards: tests wipe data, so never run against dev data.
if (!process.env.DATABASE_URL?.includes('_test')) {
  throw new Error('Refusing to run: DATABASE_URL must point at a *_test database');
}
if (!process.env.REDIS_URL?.endsWith('/1')) {
  throw new Error('Refusing to run: REDIS_URL must select Redis database 1 (ending in /1)');
}

afterAll(async () => {
  await pool.end();
  await redis.quit();
});
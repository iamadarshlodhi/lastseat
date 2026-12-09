import { afterAll } from 'vitest';
import { pool } from '../src/db/pool';

// Safety guard: tests truncate tables, so never run against the dev database.
if (!process.env.DATABASE_URL?.includes('_test')) {
  throw new Error('Refusing to run: DATABASE_URL must point at a *_test database');
}

afterAll(async () => {
  await pool.end();
});
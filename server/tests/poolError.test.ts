import { describe, it, expect } from 'vitest';
import { pool } from '../src/db/pool';

describe('pool error handling', () => {
  it('has an error listener, so a dropped connection cannot crash the process', () => {
    expect(pool.listenerCount('error')).toBeGreaterThan(0);
  });

  it('still works after the pool reports an error', async () => {
    pool.emit('error', new Error('simulated dropped connection'));
    const { rows } = await pool.query('SELECT 1 AS ok');
    expect(rows[0].ok).toBe(1);
  });

  it('recovers when a pooled connection is killed from the database side', async () => {
    // Warm up a connection, then terminate all other connections of this database.
    await pool.query('SELECT 1');
    await pool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid()`,
    );
    // A few retries: the first query may land on a connection that just died.
    let ok = false;
    for (let i = 0; i < 5 && !ok; i++) {
      try {
        const { rows } = await pool.query('SELECT 1 AS ok');
        ok = rows[0].ok === 1;
      } catch {
        // expected for the connection that was just killed
      }
    }
    expect(ok).toBe(true);
  });
});
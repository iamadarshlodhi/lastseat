import { describe, it, expect, afterEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { redis } from '../src/redis/client';

afterEach(() => {
  vi.restoreAllMocks();
});

// GET /api/events asks the database when the cache is empty, so a failing query
// reaches the error handler.
async function eventListWhenQueryFails(error: unknown) {
  await redis.flushdb(); // the cache must not answer in place of the database
  vi.spyOn(pool, 'query').mockRejectedValue(error);
  return request(app).get('/api/events');
}

const dbErrors: [string, () => unknown][] = [
  [
    'server shutting down (57P03)',
    () => Object.assign(new Error('the database system is shutting down'), { code: '57P03' }),
  ],
  [
    'administrator command (57P01)',
    () =>
      Object.assign(new Error('terminating connection due to administrator command'), {
        code: '57P01',
      }),
  ],
  ['connection terminated', () => new Error('Connection terminated unexpectedly')],
  ['pool wait timed out', () => new Error('timeout exceeded when trying to connect')],
  [
    'connection refused (AggregateError)',
    () =>
      Object.assign(
        new AggregateError([
          Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { port: 5432 }),
        ]),
        { code: 'ECONNREFUSED' },
      ),
  ],
  [
    'connection refused (single address)',
    () =>
      Object.assign(new Error('connect ECONNREFUSED 172.19.0.2:5432'), {
        code: 'ECONNREFUSED',
        port: 5432,
      }),
  ],
  [
    'read reset on a live connection (stack from pg-pool)',
    () =>
      Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
        stack: 'Error: read ECONNRESET\n    at /app/node_modules/pg-pool/index.js:45:11',
      }),
  ],
  [
    'connect reset to the database port',
    () =>
      Object.assign(new Error('connect ECONNRESET 172.19.0.4:5432'), {
        code: 'ECONNRESET',
        port: 5432,
      }),
  ],
];

describe('database outage', () => {
  it.each(dbErrors)('returns a clean 503 for: %s', async (_name, makeError) => {
    const res = await eventListWhenQueryFails(makeError());

    expect(res.status).toBe(503);
    expect(res.body.error).toBe('Database temporarily unavailable');
    expect(res.headers['retry-after']).toBe('5');
  });

  it('still returns 500 for an ordinary bug', async () => {
    const res = await eventListWhenQueryFails(new Error('something else broke'));
    expect(res.status).toBe(500);
  });

  it('a refused connection to some other port is not reported as a database outage', async () => {
    const res = await eventListWhenQueryFails(
      Object.assign(
        new AggregateError([Object.assign(new Error('connect ECONNREFUSED'), { port: 9999 })]),
        { code: 'ECONNREFUSED' },
      ),
    );
    expect(res.status).not.toBe(503);
  });
    it('a connection reset from something other than the database stays a 500', async () => {
    const res = await eventListWhenQueryFails(
      Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
        stack: 'Error: read ECONNRESET\n    at /app/node_modules/some-other-lib/index.js:1:1',
      }),
    );
    expect(res.status).toBe(500);
  });
});
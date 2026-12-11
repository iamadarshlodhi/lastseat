import { describe, it, expect, beforeEach } from 'vitest';
import { redis } from '../src/redis/client';

describe('redis connection', () => {
  beforeEach(async () => {
    await redis.flushdb();
  });

  it('supports SET NX EX: the second setter loses', async () => {
    expect(await redis.set('hold:1:1', '42', 'EX', 600, 'NX')).toBe('OK');
    expect(await redis.set('hold:1:1', '43', 'EX', 600, 'NX')).toBeNull();
    expect(await redis.get('hold:1:1')).toBe('42');

    const ttl = await redis.ttl('hold:1:1');
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it('does not touch the dev database (db 0)', async () => {
    await redis.set('only-in-test-db', '1');
    expect(await redis.dbsize()).toBe(1);
  });
});
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { redis } from '../src/redis/client';
import { slidingWindow } from '../src/redis/rateLimit';
import { resetDatabase, createUserCookies } from './helpers';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('slidingWindow', () => {
  beforeEach(async () => {
    await redis.flushdb();
  });

  it('allows up to the limit, then denies with a retry time', async () => {
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await slidingWindow('rl:test:basic', 60_000, 3));
    }

    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.slice(0, 3).map((r) => r.count)).toEqual([1, 2, 3]);
    expect(results[3].retryAfterMs).toBeGreaterThan(0);
    expect(results[3].retryAfterMs).toBeLessThanOrEqual(60_000);
  });

  it('lets requests through again once the window has slid past', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await slidingWindow('rl:test:slide', 300, 3)).allowed).toBe(true);
    }
    expect((await slidingWindow('rl:test:slide', 300, 3)).allowed).toBe(false);

    await sleep(350);
    expect((await slidingWindow('rl:test:slide', 300, 3)).allowed).toBe(true);
  });

  it('is atomic: 100 concurrent calls allow exactly 10', async () => {
    const results = await Promise.all(
      Array.from({ length: 100 }, () => slidingWindow('rl:test:race', 60_000, 10)),
    );

    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(results.filter((r) => !r.allowed)).toHaveLength(90);
  });

  it('keeps a separate counter per key', async () => {
    for (let i = 0; i < 3; i++) await slidingWindow('rl:test:user:1', 60_000, 3);

    expect((await slidingWindow('rl:test:user:1', 60_000, 3)).allowed).toBe(false);
    expect((await slidingWindow('rl:test:user:2', 60_000, 3)).allowed).toBe(true);
  });

  it('sets an expiry so idle keys clean themselves up', async () => {
    await slidingWindow('rl:test:ttl', 5000, 3);

    const pttl = await redis.pttl('rl:test:ttl');
    expect(pttl).toBeGreaterThan(0);
    expect(pttl).toBeLessThanOrEqual(5000);
  });
});

describe('rate limit middleware through the app', () => {
  let a: string;
  let b: string;

  const wrongLogin = () =>
    request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@test.local', password: 'wrong-password' });

  beforeEach(async () => {
    process.env.RATE_LIMIT_DISABLED = 'false'; // switch the limiters on
    await resetDatabase(); // also clears Redis db 1
    [a, b] = await createUserCookies(2);
  });

  afterEach(() => {
    process.env.RATE_LIMIT_DISABLED = 'true'; // other test files expect it off
    vi.restoreAllMocks();
  });

  it('rejects the 11th login attempt from one IP with 429 and Retry-After', async () => {
    for (let i = 1; i <= 10; i++) {
      expect((await wrongLogin()).status).toBe(401);
    }

    const res = await wrongLogin();
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('Too many requests');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(res.body.retryAfterSeconds).toBe(Number(res.headers['retry-after']));
  });

  it('reports RateLimit-Remaining going down by one per request', async () => {
    const first = await wrongLogin();
    const second = await wrongLogin();

    expect(first.headers['ratelimit-limit']).toBe('10');
    expect(first.headers['ratelimit-remaining']).toBe('9');
    expect(second.headers['ratelimit-remaining']).toBe('8');
  });

  it('limits holds per user: A gets 429 on the 21st, B is unaffected', async () => {
    const hold = (cookie: string, seatId: number) =>
      request(app)
        .post('/api/events/1/holds')
        .set('Cookie', cookie)
        .send({ seatIds: [seatId] });

    for (let i = 1; i <= 20; i++) {
      expect((await hold(a, 1)).status).toBe(201); // re-holding my own seat is fine
    }
    expect((await hold(a, 1)).status).toBe(429);
    expect((await hold(b, 2)).status).toBe(201);
  });

  it('limits bookings per user: 429 on the 11th attempt', async () => {
    const book = () =>
      request(app)
        .post('/api/bookings')
        .set('Cookie', a)
        .send({ eventId: 1, seatId: 1 });

    for (let i = 1; i <= 10; i++) {
      expect((await book()).status).toBe(409); // no hold, so rejected, but counted
    }
    expect((await book()).status).toBe(429);
  });

  it('does nothing when RATE_LIMIT_DISABLED is true', async () => {
    process.env.RATE_LIMIT_DISABLED = 'true';

    for (let i = 1; i <= 15; i++) {
      expect((await wrongLogin()).status).toBe(401);
    }
    expect(await redis.keys('rl:*')).toEqual([]);
  });

  it('fails open: if Redis errors, the request still goes through', async () => {
    vi.spyOn(redis, 'eval').mockRejectedValue(new Error('Command timed out'));

    const res = await wrongLogin();
    expect(res.status).toBe(401); // the normal result, not 429 or 500
    expect(res.headers['ratelimit-limit']).toBeUndefined();
  });
});
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { redis } from '../src/redis/client';
import { getOrSet, cacheKeys } from '../src/redis/cache';
import { resetDatabase, createUserCookies } from './helpers';
import { holdSeatFor } from './holdHelpers';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getOrSet', () => {
  beforeEach(async () => {
    await redis.flushdb();
  });

  it('loads once, then serves from the cache with a TTL', async () => {
    const loader = vi.fn().mockResolvedValue({ n: 1 });

    expect(await getOrSet('cache:test:a', 30, loader)).toEqual({ n: 1 });
    expect(await getOrSet('cache:test:a', 30, loader)).toEqual({ n: 1 });
    expect(loader).toHaveBeenCalledTimes(1);

    const ttl = await redis.ttl('cache:test:a');
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30);
  });

  it('never caches a null result', async () => {
    const loader = vi.fn().mockResolvedValue(null);

    expect(await getOrSet('cache:test:null', 30, loader)).toBeNull();
    expect(await getOrSet('cache:test:null', 30, loader)).toBeNull();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(await redis.exists('cache:test:null')).toBe(0);
  });

  it('stampede: 50 concurrent misses run the loader exactly once', async () => {
    let calls = 0;
    const loader = async () => {
      calls++;
      await sleep(200); // a slow query
      return { value: 'expensive' };
    };

    const results = await Promise.all(
      Array.from({ length: 50 }, () => getOrSet('cache:test:stampede', 30, loader)),
    );

    expect(calls).toBe(1);
    expect(results.every((r) => r.value === 'expensive')).toBe(true);
    expect(await redis.exists('lock:cache:test:stampede')).toBe(0); // lock released
  });

  it('releases the lock when the loader throws, and passes the error on', async () => {
    await expect(
      getOrSet('cache:test:err', 30, async () => {
        throw new Error('db down');
      }),
    ).rejects.toThrow('db down');

    expect(await redis.exists('lock:cache:test:err')).toBe(0);

    const loader = vi.fn().mockResolvedValue('ok');
    expect(await getOrSet('cache:test:err', 30, loader)).toBe('ok');
  });

  it('falls back to the loader when Redis reads fail', async () => {
    vi.spyOn(redis, 'get').mockRejectedValue(new Error('Command timed out'));
    const loader = vi.fn().mockResolvedValue({ n: 7 });

    expect(await getOrSet('cache:test:down', 30, loader)).toEqual({ n: 7 });
    expect(loader).toHaveBeenCalledTimes(1);
  });
});

describe('event endpoints use the cache', () => {
  let eventId: number;

  beforeEach(async () => {
    ({ eventId } = await resetDatabase()); // also clears Redis db 1
  });

  const getEvent = (id: number | string = eventId) =>
    request(app).get(`/api/events/${id}`);

  const book = (cookie: string, seatId: number) =>
    request(app).post('/api/bookings').set('Cookie', cookie).send({ eventId, seatId });

  it('caches the event detail and the event list', async () => {
    const first = await getEvent();
    expect(first.status).toBe(200);
    expect(first.body.event.available_seats).toBe(500);
    expect(await redis.exists(cacheKeys.event(eventId))).toBe(1);

    const second = await getEvent();
    expect(second.body).toEqual(first.body);

    expect((await request(app).get('/api/events')).status).toBe(200);
    expect(await redis.exists(cacheKeys.eventList())).toBe(1);
  });

  it('serves the cached count until something invalidates it', async () => {
    await getEvent(); // fills the cache with 500
    await pool.query("UPDATE seats SET status = 'booked' WHERE id = 1"); // change the DB behind its back

    const stale = await getEvent();
    expect(stale.body.event.available_seats).toBe(500); // still the cached value
  });

  it('a booking clears the cached count', async () => {
    const [a] = await createUserCookies(1);
    expect((await getEvent()).body.event.available_seats).toBe(500);

    await holdSeatFor(a, eventId, 1);
    expect((await book(a, 1)).status).toBe(201);

    expect(await redis.exists(cacheKeys.event(eventId))).toBe(0);
    expect((await getEvent()).body.event.available_seats).toBe(499);
  });

  it('a cancellation clears the cached count', async () => {
    const [a] = await createUserCookies(1);
    await holdSeatFor(a, eventId, 1);
    const booked = await book(a, 1);
    expect(booked.status).toBe(201);
    expect((await getEvent()).body.event.available_seats).toBe(499); // cached now

    const cancelled = await request(app)
      .post(`/api/bookings/${booked.body.booking.id}/cancel`)
      .set('Cookie', a);
    expect(cancelled.status).toBe(200);
    expect((await getEvent()).body.event.available_seats).toBe(500);
  });

  it('does not cache a missing event', async () => {
    expect((await getEvent(999)).status).toBe(404);
    expect(await redis.exists(cacheKeys.event(999))).toBe(0);
  });

  it('uses one cache key for /events/1 and /events/01', async () => {
    await getEvent(eventId);
    await getEvent(`0${eventId}`);

    expect(await redis.exists(cacheKeys.event(eventId))).toBe(1);
    expect(await redis.exists(`cache:event:0${eventId}`)).toBe(0);
  });

  it('still answers from the database when the cache is unavailable', async () => {
    vi.spyOn(redis, 'get').mockRejectedValue(new Error('Command timed out'));

    const res = await getEvent();
    expect(res.status).toBe(200);
    expect(res.body.event.available_seats).toBe(500);
  });
});
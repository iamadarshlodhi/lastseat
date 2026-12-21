import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { redis } from '../src/redis/client';
import { holdKey } from '../src/redis/holds';
import { resetDatabase, createUserCookies } from './helpers';
import { userIdFromCookie } from './holdHelpers';

let eventId: number;
let a: string; // cookie of user A
let b: string; // cookie of user B

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const hold = (cookie: string, seatIds: number[]) =>
  request(app)
    .post(`/api/events/${eventId}/holds`)
    .set('Cookie', cookie)
    .send({ seatIds });

const release = (cookie: string, seatId: number | string) =>
  request(app)
    .delete(`/api/events/${eventId}/holds/${seatId}`)
    .set('Cookie', cookie);

const book = (cookie: string, seatId: number) =>
  request(app).post('/api/bookings').set('Cookie', cookie).send({ eventId, seatId });

// Make a hold expire for real, then wait until Redis has dropped it.
async function expireHold(seatId: number) {
  await redis.pexpire(holdKey(eventId, seatId), 100);
  await sleep(250);
}

beforeEach(async () => {
  ({ eventId } = await resetDatabase()); // also clears Redis db 1
  [a, b] = await createUserCookies(2);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DELETE /api/events/:eventId/holds/:seatId', () => {
  it('releases my hold, and then another user can hold the seat', async () => {
    await hold(a, [1]);

    expect((await release(a, 1)).status).toBe(204);
    expect(await redis.exists(holdKey(eventId, 1))).toBe(0);
    expect((await hold(b, [1])).status).toBe(201);
  });

  it('is idempotent: releasing a missing hold returns 204', async () => {
    expect((await release(a, 1)).status).toBe(204);
    expect((await release(a, 1)).status).toBe(204);
  });

  it('refuses to release someone elses hold and leaves it intact', async () => {
    await hold(a, [1]);

    const res = await release(b, 1);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Seat is held by someone else');
    expect(await redis.get(holdKey(eventId, 1))).toBe(userIdFromCookie(a));
  });

  it('late release does not delete the new holder hold (the Lua script matters)', async () => {
    await hold(a, [1]);
    await expireHold(1); // A's hold expires
    expect((await hold(b, [1])).status).toBe(201); // B takes the seat

    const res = await release(a, 1); // A's slow client releases late
    expect(res.status).toBe(409);
    expect(await redis.get(holdKey(eventId, 1))).toBe(userIdFromCookie(b));
  });

  it('returns 400 for a bad seat id and 401 without a cookie', async () => {
    expect((await release(a, 'abc')).status).toBe(400);

    const anon = await request(app).delete(`/api/events/${eventId}/holds/1`);
    expect(anon.status).toBe(401);
  });
});

describe('booking with holds: expiry and cleanup', () => {
  it('rejects a booking after the hold has expired', async () => {
    await hold(a, [1]);
    await expireHold(1);

    const res = await book(a, 1);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Hold expired or missing');
  });

  it('rejects a hold that is about to expire and leaves the seat available', async () => {
    await hold(a, [1]);
    await redis.pexpire(holdKey(eventId, 1), 900); // under the 1000 ms limit

    const res = await book(a, 1);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Hold is about to expire');

    const { rows } = await pool.query("SELECT status FROM seats WHERE id = 1");
    expect(rows[0].status).toBe('available');
  });

  it('deletes my hold after a successful booking', async () => {
    await hold(a, [1]);

    expect((await book(a, 1)).status).toBe(201);
    expect(await redis.exists(holdKey(eventId, 1))).toBe(0);
  });
});

describe('GET /api/events/:eventId/seats shows holds', () => {
  it('marks held, booked and available seats without exposing the holder', async () => {
    await hold(a, [1, 2]);
    expect((await book(a, 2)).status).toBe(201); // seat 2 becomes booked, hold released

    const res = await request(app).get(`/api/events/${eventId}/seats`);
    expect(res.status).toBe(200);

    const [s1, s2, s3] = res.body.seats;
    expect(s1.status).toBe('held');
    expect(s2.status).toBe('booked');
    expect(s3.status).toBe('available');
    expect(Object.keys(s1).sort()).toEqual(['event_id', 'id', 'label', 'status']);
  });
});

describe('Redis failure', () => {
  it('returns 503 for holds and leaves no keys behind', async () => {
    vi.spyOn(redis, 'eval').mockRejectedValue(new Error('Command timed out'));

    const res = await hold(a, [1]);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('Holds temporarily unavailable');

    vi.restoreAllMocks();
    expect(await redis.keys('hold:*')).toEqual([]);
  });

  it('returns 503 for booking when the hold check cannot reach Redis', async () => {
    vi.spyOn(redis, 'multi').mockImplementation(() => {
      throw new Error('Command timed out');
    });

    const res = await book(a, 1);
    expect(res.status).toBe(503);
  });

  it('still serves the seat map from the database when Redis fails', async () => {
    await hold(a, [1]);
    vi.spyOn(redis, 'mget').mockRejectedValue(new Error('Command timed out'));

    const res = await request(app).get(`/api/events/${eventId}/seats`);
    expect(res.status).toBe(200);
    expect(res.body.seats).toHaveLength(500);
    expect(res.body.seats[0].status).toBe('available'); // database status, no overlay
  });
});
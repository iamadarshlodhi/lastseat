import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { redis } from '../src/redis/client';
import { holdKey } from '../src/redis/holds';
import { resetDatabase, createUserCookies } from './helpers';
import { userIdFromCookie } from './holdHelpers';

let eventId: number;
let cookies: string[];

beforeEach(async () => {
  ({ eventId } = await resetDatabase()); // also clears Redis database 1
  cookies = await createUserCookies(100);
});

const hold = (cookie: string, seatIds: unknown[]) =>
  request(app)
    .post(`/api/events/${eventId}/holds`)
    .set('Cookie', cookie)
    .send({ seatIds });

const book = (cookie: string, seatId: number) =>
  request(app).post('/api/bookings').set('Cookie', cookie).send({ eventId, seatId });

describe('POST /api/events/:eventId/holds', () => {
  it('creates holds with a TTL and the holder id', async () => {
    const [a] = cookies;
    const res = await hold(a, [1, 2]);

    expect(res.status).toBe(201);
    expect(res.body.holds.map((h: { seatId: number }) => h.seatId)).toEqual([1, 2]);
    expect(await redis.get(holdKey(eventId, 1))).toBe(userIdFromCookie(a));

    const ttl = await redis.ttl(holdKey(eventId, 1));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it('rejects a second user for the same seat', async () => {
    const [a, b] = cookies;
    expect((await hold(a, [1])).status).toBe(201);

    expect((await hold(b, [1])).status).toBe(409);
    expect(await redis.get(holdKey(eventId, 1))).toBe(userIdFromCookie(a));
  });

  it('lets exactly one of 100 concurrent users hold a seat', async () => {
    const responses = await Promise.all(cookies.map((c) => hold(c, [1])));

    const winnerIndex = responses.findIndex((r) => r.status === 201);
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(99);
    expect(await redis.get(holdKey(eventId, 1))).toBe(
      userIdFromCookie(cookies[winnerIndex]),
    );
  });

  it('lets the same user re-hold without extending the TTL', async () => {
    const [a] = cookies;
    await hold(a, [1]);
    await redis.expire(holdKey(eventId, 1), 100);

    expect((await hold(a, [1])).status).toBe(201);
    expect(await redis.ttl(holdKey(eventId, 1))).toBeLessThanOrEqual(100);
  });

  it('is all-or-nothing and leaves other users holds intact', async () => {
    const [a, b] = cookies;
    await hold(a, [2]);

    const res = await hold(b, [1, 2, 3]);
    expect(res.status).toBe(409);
    expect(await redis.get(holdKey(eventId, 1))).toBeNull();
    expect(await redis.get(holdKey(eventId, 3))).toBeNull();
    expect(await redis.get(holdKey(eventId, 2))).toBe(userIdFromCookie(a));
  });

  it('does not release my existing hold when a later seat fails', async () => {
    const [a, b] = cookies;
    await hold(a, [1]);
    await hold(b, [2]);

    expect((await hold(a, [1, 2])).status).toBe(409);
    expect(await redis.get(holdKey(eventId, 1))).toBe(userIdFromCookie(a));
  });

  it('returns 409 for a booked seat and 404 for an unknown one, with no holds left', async () => {
    const [a] = cookies;
    await pool.query("UPDATE seats SET status = 'booked' WHERE id = 3");

    expect((await hold(a, [3])).status).toBe(409);
    expect((await hold(a, [1, 9999])).status).toBe(404);
    expect(await redis.keys('hold:*')).toEqual([]);
  });

  it.each<[string, object]>([
    ['an empty list', { seatIds: [] }],
    ['five seats', { seatIds: [1, 2, 3, 4, 5] }],
    ['duplicate ids', { seatIds: [1, 1] }],
    ['a non-numeric id', { seatIds: ['x'] }],
    ['a missing field', {}],
  ])('returns 400 for %s', async (_name, body) => {
    const res = await request(app)
      .post(`/api/events/${eventId}/holds`)
      .set('Cookie', cookies[0])
      .send(body);
    expect(res.status).toBe(400);
  });

  it('returns 400 for a bad event id and 401 without a cookie', async () => {
    const bad = await request(app)
      .post('/api/events/abc/holds')
      .set('Cookie', cookies[0])
      .send({ seatIds: [1] });
    expect(bad.status).toBe(400);

    const anon = await request(app)
      .post(`/api/events/${eventId}/holds`)
      .send({ seatIds: [1] });
    expect(anon.status).toBe(401);
  });
});

describe('POST /api/bookings requires a hold', () => {
  it('rejects a booking when there is no hold', async () => {
    const res = await book(cookies[0], 1);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Hold expired or missing');
  });

  it('rejects a booking when someone else holds the seat', async () => {
    const [a, b] = cookies;
    await hold(a, [1]);

    const res = await book(b, 1);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Seat is held by someone else');

    const { rows } = await pool.query("SELECT status FROM seats WHERE id = 1");
    expect(rows[0].status).toBe('available');
  });

  it('books the seat when I hold it (hold, then book, end to end)', async () => {
    const [a] = cookies;
    expect((await hold(a, [1])).status).toBe(201);

    const res = await book(a, 1);
    expect(res.status).toBe(201);
    expect(res.body.booking.seat_id).toBe('1');

    const { rows } = await pool.query("SELECT status FROM seats WHERE id = 1");
    expect(rows[0].status).toBe('booked');
  });
});
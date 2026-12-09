import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { resetDatabase, createUserCookies } from './helpers';

const BOOKING_ROUTES = ['/api/bookings', '/api/bookings/conditional'];
const ALL_ROUTES = [...BOOKING_ROUTES, '/api/bookings/any'];

// Lock-then-check and conditional UPDATE: many users, one seat.
describe.each(BOOKING_ROUTES)('POST %s on one seat', (route) => {
  it('lets exactly one of 100 concurrent requests book it', async () => {
    const CONCURRENCY = 100;
    const { eventId } = await resetDatabase();
    const cookies = await createUserCookies(CONCURRENCY);
    const seatId = 1;

    const responses = await Promise.all(
      cookies.map((cookie) =>
        request(app).post(route).set('Cookie', cookie).send({ eventId, seatId }),
      ),
    );

    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(CONCURRENCY - 1);

    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM bookings WHERE seat_id = $1 AND status = 'confirmed'",
      [seatId],
    );
    expect(rows[0].n).toBe(1);
  });
});

// SKIP LOCKED: many users, any seat.
describe('POST /api/bookings/any', () => {
  it('gives 50 concurrent users 50 distinct seats', async () => {
    const { eventId } = await resetDatabase();
    const cookies = await createUserCookies(50);

    const responses = await Promise.all(
      cookies.map((cookie) =>
        request(app)
          .post('/api/bookings/any')
          .set('Cookie', cookie)
          .send({ eventId }),
      ),
    );

    expect(responses.every((r) => r.status === 201)).toBe(true);

    const seatIds = new Set(responses.map((r) => r.body.seat.id));
    expect(seatIds.size).toBe(50);

    const { rows } = await pool.query<{
      bookings: number;
      distinct_seats: number;
    }>(
      `SELECT count(*)::int AS bookings,
              count(DISTINCT seat_id)::int AS distinct_seats
       FROM bookings WHERE status = 'confirmed'`,
    );
    expect(rows[0]).toEqual({ bookings: 50, distinct_seats: 50 });
  });

  it('returns 409 once seats run out (20 seats, 50 users)', async () => {
    const { eventId } = await resetDatabase(20);
    const cookies = await createUserCookies(50);

    const responses = await Promise.all(
      cookies.map((cookie) =>
        request(app)
          .post('/api/bookings/any')
          .set('Cookie', cookie)
          .send({ eventId }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const soldOut = responses.filter((r) => r.status === 409);

    expect(created).toHaveLength(20);
    expect(soldOut).toHaveLength(30);
    expect(soldOut.every((r) => r.body.error === 'No seats available')).toBe(true);

    const seatIds = new Set(created.map((r) => r.body.seat.id));
    expect(seatIds.size).toBe(20);

    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM bookings WHERE status = 'confirmed'",
    );
    expect(rows[0].n).toBe(20);
  });
});

// Quick non-concurrent checks.
describe('request validation', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it.each(ALL_ROUTES)('%s returns 401 without a cookie', async (route) => {
    const res = await request(app).post(route).send({ eventId: 1, seatId: 1 });
    expect(res.status).toBe(401);
  });

  it.each(BOOKING_ROUTES)('%s returns 404 for an unknown seat', async (route) => {
    const [cookie] = await createUserCookies(1);
    const res = await request(app)
      .post(route)
      .set('Cookie', cookie)
      .send({ eventId: 1, seatId: 9999 });
    expect(res.status).toBe(404);
  });

  it.each(ALL_ROUTES)('%s returns 400 for a bad body', async (route) => {
    const [cookie] = await createUserCookies(1);
    const res = await request(app)
      .post(route)
      .set('Cookie', cookie)
      .send({ eventId: 'abc', seatId: 1 });
    expect(res.status).toBe(400);
  });
});
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { resetDatabase, createUserCookies } from './helpers';
import { holdSeatFor } from './holdHelpers';

const ALL_ROUTES = [
  '/api/bookings',
  '/api/bookings/conditional',
  '/api/bookings/any',
];

// Lock-then-check route. A hold is now required and only one user can own it,
// so the race left for the database is the holder submitting many times at once.
describe('POST /api/bookings: one holder submits 100 times at once', () => {
  it('creates exactly one booking', async () => {
    const CONCURRENCY = 100;
    const { eventId } = await resetDatabase();
    const [cookie] = await createUserCookies(1);
    const seatId = 1;
    await holdSeatFor(cookie, eventId, seatId);

    const responses = await Promise.all(
      Array.from({ length: CONCURRENCY }, () =>
        request(app)
          .post('/api/bookings')
          .set('Cookie', cookie)
          .send({ eventId, seatId }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const rejected = responses.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(CONCURRENCY - 1);
    expect(
      rejected.every((r) =>
        ['Seat is already booked', 'Hold expired or missing'].includes(r.body.error),
      ),
    ).toBe(true);

    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM bookings WHERE seat_id = $1 AND status = 'confirmed'",
      [seatId],
    );
    expect(rows[0].n).toBe(1);
  });
});

// Conditional UPDATE route: no hold needed, 100 different users race for one seat.
describe('POST /api/bookings/conditional: 100 users, one seat', () => {
  it('lets exactly one user book it', async () => {
    const CONCURRENCY = 100;
    const { eventId } = await resetDatabase();
    const cookies = await createUserCookies(CONCURRENCY);
    const seatId = 1;

    const responses = await Promise.all(
      cookies.map((cookie) =>
        request(app)
          .post('/api/bookings/conditional')
          .set('Cookie', cookie)
          .send({ eventId, seatId }),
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
        request(app).post('/api/bookings/any').set('Cookie', cookie).send({ eventId }),
      ),
    );

    expect(responses.every((r) => r.status === 201)).toBe(true);
    expect(new Set(responses.map((r) => r.body.seat.id)).size).toBe(50);

    const { rows } = await pool.query<{ bookings: number; distinct_seats: number }>(
      `SELECT count(*)::int AS bookings, count(DISTINCT seat_id)::int AS distinct_seats
       FROM bookings WHERE status = 'confirmed'`,
    );
    expect(rows[0]).toEqual({ bookings: 50, distinct_seats: 50 });
  });

  it('returns 409 once seats run out (20 seats, 50 users)', async () => {
    const { eventId } = await resetDatabase(20);
    const cookies = await createUserCookies(50);

    const responses = await Promise.all(
      cookies.map((cookie) =>
        request(app).post('/api/bookings/any').set('Cookie', cookie).send({ eventId }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const soldOut = responses.filter((r) => r.status === 409);
    expect(created).toHaveLength(20);
    expect(soldOut).toHaveLength(30);
    expect(soldOut.every((r) => r.body.error === 'No seats available')).toBe(true);
    expect(new Set(created.map((r) => r.body.seat.id)).size).toBe(20);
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

  it('/api/bookings returns 409 without a hold, even for an unknown seat', async () => {
    const [cookie] = await createUserCookies(1);
    const res = await request(app)
      .post('/api/bookings')
      .set('Cookie', cookie)
      .send({ eventId: 1, seatId: 9999 });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Hold expired or missing');
  });

  it('/api/bookings/conditional returns 404 for an unknown seat', async () => {
    const [cookie] = await createUserCookies(1);
    const res = await request(app)
      .post('/api/bookings/conditional')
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
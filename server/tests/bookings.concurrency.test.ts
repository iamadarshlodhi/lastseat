import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { resetDatabase, createUserCookies } from './helpers';
import { holdSeatFor, userIdFromCookie } from './holdHelpers';

const ROUTE = '/api/bookings';

// Only the hold owner can reach the database lock, so the race left for it is
// the holder submitting many times at once (a double click, or client retries).
describe('POST /api/bookings: one holder submits 100 times at once', () => {
  it('creates exactly one booking', async () => {
    const CONCURRENCY = 100;
    const { eventId } = await resetDatabase();
    const [cookie] = await createUserCookies(1);
    const seatId = 1;
    await holdSeatFor(cookie, eventId, seatId);

    const responses = await Promise.all(
      Array.from({ length: CONCURRENCY }, () =>
        request(app).post(ROUTE).set('Cookie', cookie).send({ eventId, seatId }),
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

// Many different users, one seat: only the holder may book it.
describe('POST /api/bookings: 100 users, one seat, one holder', () => {
  it('lets only the holder book it', async () => {
    const CONCURRENCY = 100;
    const { eventId } = await resetDatabase();
    const cookies = await createUserCookies(CONCURRENCY);
    const seatId = 1;
    await holdSeatFor(cookies[0], eventId, seatId); // user 0 holds the seat

    const responses = await Promise.all(
      cookies.map((cookie) =>
        request(app).post(ROUTE).set('Cookie', cookie).send({ eventId, seatId }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const rejected = responses.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(CONCURRENCY - 1);

    // The one booking belongs to the holder.
    expect(String(created[0].body.booking.user_id)).toBe(userIdFromCookie(cookies[0]));

    // The holder's request may finish before the others arrive, which releases
    // the hold, so a late request sees either message.
    expect(
      rejected.every((r) =>
        ['Seat is held by someone else', 'Hold expired or missing'].includes(r.body.error),
      ),
    ).toBe(true);

    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM bookings WHERE seat_id = $1 AND status = 'confirmed'",
      [seatId],
    );
    expect(rows[0].n).toBe(1);
  });
});

// Quick non-concurrent checks.
describe('request validation', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('returns 401 without a cookie', async () => {
    const res = await request(app).post(ROUTE).send({ eventId: 1, seatId: 1 });
    expect(res.status).toBe(401);
  });

  it('returns 409 without a hold, even for an unknown seat', async () => {
    const [cookie] = await createUserCookies(1);
    const res = await request(app)
      .post(ROUTE)
      .set('Cookie', cookie)
      .send({ eventId: 1, seatId: 9999 });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Hold expired or missing');
  });

  it('returns 400 for a bad body', async () => {
    const [cookie] = await createUserCookies(1);
    const res = await request(app)
      .post(ROUTE)
      .set('Cookie', cookie)
      .send({ eventId: 'abc', seatId: 1 });
    expect(res.status).toBe(400);
  });
});
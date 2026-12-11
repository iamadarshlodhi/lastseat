import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { redis } from '../src/redis/client.js';
import { holdKey } from '../src/redis/holds.js';
import { resetDatabase } from './helpers.js';

describe('Day 10: booking history and atomic cancellation', () => {
  // Day 11: start every test from a clean database AND a clean Redis db 1.
  beforeEach(async () => {
    await resetDatabase();
  });

  async function signupUser(email: string) {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'Password123!' })
      .expect(201);

    return {
      user: res.body.user,
      cookie: res.headers['set-cookie'],
    };
  }

  // Day 11: booking now requires a hold. A plain SET (no NX) overwrites any
  // old hold, which mirrors "the previous holder's hold is gone".
  async function holdSeat(
    user: { id: string | number },
    eventId: number,
    seatId: number,
  ) {
    await redis.set(holdKey(eventId, seatId), String(user.id), 'EX', 600);
  }

  async function seedEventWithSeats(seatCount = 3) {
    const eventRes = await pool.query<{ id: string }>(
      `INSERT INTO events (name, venue, starts_at, sale_opens_at, total_seats)
       VALUES ('Day 10 Concert', 'Main Arena', now() + interval '7 days', now() - interval '1 hour', $1)
       RETURNING id`,
      [seatCount],
    );
    const eventId = Number(eventRes.rows[0].id);

    const seatsRes = await pool.query<{ id: string; label: string }>(
      `INSERT INTO seats (event_id, label, status)
       SELECT $1, 'A-' || g, 'available'
       FROM generate_series(1, $2) AS g
       RETURNING id, label`,
      [eventId, seatCount],
    );

    return {
      eventId,
      seats: seatsRes.rows.map((s) => ({
        id: Number(s.id),
        label: s.label,
      })),
    };
  }

  it('lists only the authenticated user bookings ordered newest-first', async () => {
    const alice = await signupUser('alice-day10@example.com');
    const bob = await signupUser('bob-day10@example.com');
    const { eventId, seats } = await seedEventWithSeats(3);

    await holdSeat(alice.user, eventId, seats[0].id);
    const firstBooking = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

    await holdSeat(alice.user, eventId, seats[1].id);
    const secondBooking = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[1].id })
      .expect(201);

    await holdSeat(bob.user, eventId, seats[2].id);
    await request(app)
      .post('/api/bookings')
      .set('Cookie', bob.cookie)
      .send({ eventId, seatId: seats[2].id })
      .expect(201);

    const listRes = await request(app)
      .get('/api/bookings')
      .set('Cookie', alice.cookie)
      .expect(200);

    expect(listRes.body.bookings).toHaveLength(2);
    expect(String(listRes.body.bookings[0].id)).toBe(
      String(secondBooking.body.booking.id),
    );
    expect(String(listRes.body.bookings[1].id)).toBe(
      String(firstBooking.body.booking.id),
    );
    expect(listRes.body.bookings[0]).toMatchObject({
      status: 'confirmed',
      event_name: 'Day 10 Concert',
      venue: 'Main Arena',
      seat_label: seats[1].label,
    });
  });

  it('breaks created_at ties deterministically using id DESC', async () => {
    const alice = await signupUser('alice-tie@example.com');
    const { eventId, seats } = await seedEventWithSeats(2);

    await holdSeat(alice.user, eventId, seats[0].id);
    const b1 = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

    await holdSeat(alice.user, eventId, seats[1].id);
    const b2 = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[1].id })
      .expect(201);

    await pool.query(
      `UPDATE bookings
       SET created_at = '2026-01-01T00:00:00Z'
       WHERE id IN ($1, $2)`,
      [b1.body.booking.id, b2.body.booking.id],
    );

    const listRes = await request(app)
      .get('/api/bookings')
      .set('Cookie', alice.cookie)
      .expect(200);

    expect(
      listRes.body.bookings.map((b: { id: string }) => String(b.id)),
    ).toEqual([String(b2.body.booking.id), String(b1.body.booking.id)]);
  });

  it('returns 200 for booking owner, 404 for another user, and 400 for invalid id', async () => {
    const alice = await signupUser('alice-detail@example.com');
    const bob = await signupUser('bob-detail@example.com');
    const { eventId, seats } = await seedEventWithSeats(1);

    await holdSeat(alice.user, eventId, seats[0].id);
    const created = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

    const bookingId = created.body.booking.id;

    const ownerRes = await request(app)
      .get(`/api/bookings/${bookingId}`)
      .set('Cookie', alice.cookie)
      .expect(200);

    expect(String(ownerRes.body.booking.id)).toBe(String(bookingId));
    expect(ownerRes.body.booking.seat_label).toBe(seats[0].label);

    await request(app)
      .get(`/api/bookings/${bookingId}`)
      .set('Cookie', bob.cookie)
      .expect(404);

    await request(app)
      .get('/api/bookings/not-a-number')
      .set('Cookie', alice.cookie)
      .expect(400);
  });

  it('cancels a booking, releases the seat back to available, and allows re-booking', async () => {
    const alice = await signupUser('alice-cancel@example.com');
    const bob = await signupUser('bob-rebook@example.com');
    const { eventId, seats } = await seedEventWithSeats(1);

    await holdSeat(alice.user, eventId, seats[0].id);
    const created = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

    const bookingId = created.body.booking.id;

    // Cross-user cancel must return 404
    await request(app)
      .post(`/api/bookings/${bookingId}/cancel`)
      .set('Cookie', bob.cookie)
      .expect(404);

    // Owner cancels booking
    const cancelRes = await request(app)
      .post(`/api/bookings/${bookingId}/cancel`)
      .set('Cookie', alice.cookie)
      .expect(200);

    expect(cancelRes.body.booking.status).toBe('cancelled');

    // Verify seat is available again
    const seatsRes = await request(app)
      .get(`/api/events/${eventId}/seats`)
      .expect(200);

    expect(seatsRes.body.seats[0]).toMatchObject({
      status: 'available',
    });

    // Bob holds the freed seat (overwrites Alice's leftover hold; Day 12
    // makes a successful booking release its own hold), then books it
    await holdSeat(bob.user, eventId, seats[0].id);
    const rebookRes = await request(app)
      .post('/api/bookings')
      .set('Cookie', bob.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

    expect(rebookRes.body.booking.status).toBe('confirmed');
  });

  it('returns 404 when another user tries to cancel and leaves the booking confirmed', async () => {
    const alice = await signupUser('alice-owned-cancel@example.com');
    const bob = await signupUser('bob-intruder-cancel@example.com');
    const { eventId, seats } = await seedEventWithSeats(1);

    await holdSeat(alice.user, eventId, seats[0].id);
    const created = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

    const bookingId = created.body.booking.id;

    // Bob attempts to cancel Alice's booking
    await request(app)
      .post(`/api/bookings/${bookingId}/cancel`)
      .set('Cookie', bob.cookie)
      .expect(404);

    // Alice's booking is still confirmed
    const detailRes = await request(app)
      .get(`/api/bookings/${bookingId}`)
      .set('Cookie', alice.cookie)
      .expect(200);

    expect(detailRes.body.booking.status).toBe('confirmed');

    // ...and the seat was not released
    const seatRow = await pool.query<{ status: string }>(
      'SELECT status FROM seats WHERE id = $1',
      [seats[0].id],
    );
    expect(seatRow.rows[0].status).toBe('booked');
  });

  it('serializes concurrent double-cancel requests to one 200 and one 409', async () => {
    const alice = await signupUser('alice-race-cancel@example.com');
    const { eventId, seats } = await seedEventWithSeats(1);

    await holdSeat(alice.user, eventId, seats[0].id);
    const created = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

    const bookingId = created.body.booking.id;

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/bookings/${bookingId}/cancel`)
        .set('Cookie', alice.cookie),
      request(app)
        .post(`/api/bookings/${bookingId}/cancel`)
        .set('Cookie', alice.cookie),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
  });
});
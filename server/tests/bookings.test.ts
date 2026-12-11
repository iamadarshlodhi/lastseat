import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { pool } from '../src/db/pool.js';

describe('Day 10: booking history and atomic cancellation', () => {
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

    const firstBooking = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

    const secondBooking = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[1].id })
      .expect(201);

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

    const b1 = await request(app)
      .post('/api/bookings')
      .set('Cookie', alice.cookie)
      .send({ eventId, seatId: seats[0].id })
      .expect(201);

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

    // Bob can now book the freed seat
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
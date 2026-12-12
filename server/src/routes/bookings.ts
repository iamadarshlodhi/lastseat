import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validateBody } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { redis } from '../redis/client.js';
import { holdKey, releaseHoldIfOwner } from '../redis/holds.js';
import { rateLimit } from '../middleware/rateLimit.js';
const bookingsLimiter = rateLimit({ name: 'bookings', windowMs: 60_000, limit: 10, by: 'user' });

export const bookingsRouter = Router();

const createBookingSchema = z.object({
  eventId: z.number().int().positive(),
  seatId: z.number().int().positive(),
});

const bookAnySeatSchema = z.object({
  eventId: z.number().int().positive(),
});

const listBookingsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const bookingIdParamSchema = z.coerce.number().int().positive();

function isSeatTakenError(err: unknown): boolean {
  return (
    (err as { constraint?: string }).constraint ===
    'bookings_one_confirmed_per_seat'
  );
}

// Approach 1: lock the seat row, then check, then update.
// Day 11/12: the caller must hold the seat, and the hold is released afterwards.
bookingsRouter.post(
  '/',
  requireAuth,
  bookingsLimiter,
  validateBody(createBookingSchema),
  async (req, res, next) => {
    const { eventId, seatId } = req.body as z.infer<typeof createBookingSchema>;
    const userId = req.user!.id;
    let client: PoolClient | undefined;

    try {
      // Check the hold BEFORE pool.connect(): a rejected request never takes a
      // database connection. One round trip reads the owner and the time left.
      const key = holdKey(eventId, seatId);
      const results = await redis.multi().get(key).pttl(key).exec();

      const failed = results?.find(([err]) => err);
      if (!results || failed) {
        throw failed?.[0] ?? new Error('Connection is closed');
      }

      const owner = (results[0][1] ?? null) as string | null;
      const pttl = results[1][1] as number;

      if (owner === null) {
        res.status(409).json({ error: 'Hold expired or missing' });
        return;
      }
      if (owner !== userId) {
        res.status(409).json({ error: 'Seat is held by someone else' });
        return;
      }
      if (pttl < 1000) {
        res.status(409).json({ error: 'Hold is about to expire' });
        return;
      }

      client = await pool.connect();
      await client.query('BEGIN');

      const seatResult = await client.query<{ id: string; status: string }>(
        'SELECT id, status FROM seats WHERE id = $1 AND event_id = $2 FOR UPDATE',
        [seatId, eventId],
      );

      const seat = seatResult.rows[0];
      if (!seat) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Seat not found for this event' });
        return;
      }

      if (seat.status !== 'available') {
        await client.query('ROLLBACK');
        res.status(409).json({ error: 'Seat is already booked' });
        return;
      }

      await client.query("UPDATE seats SET status = 'booked' WHERE id = $1", [
        seatId,
      ]);

      const { rows } = await client.query(
        `INSERT INTO bookings (user_id, event_id, seat_id)
         VALUES ($1, $2, $3)
         RETURNING id, user_id, event_id, seat_id, status, created_at`,
        [userId, eventId, seatId],
      );

      await client.query('COMMIT');

      // Best effort: the booking already succeeded, so a Redis hiccup here must
      // not fail the request. If this fails, the hold's TTL cleans it up anyway.
      await releaseHoldIfOwner(eventId, seatId, userId).catch(() => {});

      res.status(201).json({ booking: rows[0] });
    } catch (err) {
      if (client) {
        await client.query('ROLLBACK').catch(() => {});
      }
      if (isSeatTakenError(err)) {
        res.status(409).json({ error: 'Seat is already booked' });
        return;
      }
      next(err);
    } finally {
      client?.release();
    }
  },
);

// Approach 2: one conditional UPDATE does the check and the write together.
bookingsRouter.post(
  '/conditional',
  requireAuth,
  validateBody(createBookingSchema),
  async (req, res, next) => {
    const { eventId, seatId } = req.body as z.infer<typeof createBookingSchema>;
    let client: PoolClient | undefined;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      const updated = await client.query(
        `UPDATE seats SET status = 'booked'
         WHERE id = $1 AND event_id = $2 AND status = 'available'
         RETURNING id`,
        [seatId, eventId],
      );

      if (updated.rowCount === 0) {
        // 0 rows means "no such seat" or "already booked". Find out which.
        const exists = await client.query(
          'SELECT 1 FROM seats WHERE id = $1 AND event_id = $2',
          [seatId, eventId],
        );
        await client.query('ROLLBACK');
        if (exists.rowCount === 0) {
          res.status(404).json({ error: 'Seat not found for this event' });
        } else {
          res.status(409).json({ error: 'Seat is already booked' });
        }
        return;
      }

      const { rows } = await client.query(
        `INSERT INTO bookings (user_id, event_id, seat_id)
         VALUES ($1, $2, $3)
         RETURNING id, user_id, event_id, seat_id, status, created_at`,
        [req.user!.id, eventId, seatId],
      );

      await client.query('COMMIT');
      res.status(201).json({ booking: rows[0] });
    } catch (err) {
      if (client) {
        await client.query('ROLLBACK').catch(() => {});
      }
      if (isSeatTakenError(err)) {
        res.status(409).json({ error: 'Seat is already booked' });
        return;
      }
      next(err);
    } finally {
      client?.release();
    }
  },
);

// Approach 3: pick any free seat; SKIP LOCKED passes over seats other
// requests are already taking, so callers never wait on each other.
bookingsRouter.post(
  '/any',
  requireAuth,
  validateBody(bookAnySeatSchema),
  async (req, res, next) => {
    const { eventId } = req.body as z.infer<typeof bookAnySeatSchema>;
    let client: PoolClient | undefined;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      const seatResult = await client.query<{ id: string; label: string }>(
        `SELECT id, label FROM seats
         WHERE event_id = $1 AND status = 'available'
         ORDER BY id
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [eventId],
      );

      const seat = seatResult.rows[0];
      if (!seat) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: 'No seats available' });
        return;
      }

      await client.query("UPDATE seats SET status = 'booked' WHERE id = $1", [
        seat.id,
      ]);

      const { rows } = await client.query(
        `INSERT INTO bookings (user_id, event_id, seat_id)
         VALUES ($1, $2, $3)
         RETURNING id, user_id, event_id, seat_id, status, created_at`,
        [req.user!.id, eventId, seat.id],
      );

      await client.query('COMMIT');
      res.status(201).json({
        booking: rows[0],
        seat: { id: seat.id, label: seat.label },
      });
    } catch (err) {
      if (client) {
        await client.query('ROLLBACK').catch(() => {});
      }
      next(err);
    } finally {
      client?.release();
    }
  },
);

// Day 10 (1/3): list the logged-in user's bookings newest-first
// Uses composite index bookings_user_created_idx (user_id, created_at DESC)
bookingsRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const parsedQuery = listBookingsQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({
        error: 'Invalid query parameters',
        details: parsedQuery.error.flatten(),
      });
      return;
    }

    const { limit } = parsedQuery.data;

    const { rows } = await pool.query(
      `SELECT
         b.id,
         b.status,
         b.created_at,
         e.id AS event_id,
         e.name AS event_name,
         e.venue,
         e.starts_at,
         s.id AS seat_id,
         s.label AS seat_label
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       JOIN seats s ON s.id = b.seat_id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT $2`,
      [req.user!.id, limit],
    );

    res.status(200).json({ bookings: rows });
  } catch (err) {
    next(err);
  }
});

// Day 10 (2/3): get a single booking belonging to the logged-in user
bookingsRouter.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const parsedId = bookingIdParamSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Invalid booking id' });
      return;
    }

    const { rows } = await pool.query(
      `SELECT
         b.id,
         b.status,
         b.created_at,
         e.id AS event_id,
         e.name AS event_name,
         e.venue,
         e.starts_at,
         s.id AS seat_id,
         s.label AS seat_label
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       JOIN seats s ON s.id = b.seat_id
       WHERE b.id = $1 AND b.user_id = $2`,
      [parsedId.data, req.user!.id],
    );

    if (rows.length === 0) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    res.status(200).json({ booking: rows[0] });
  } catch (err) {
    next(err);
  }
});

// Day 10 (3/3): atomically cancel a confirmed booking and release its seat
bookingsRouter.post('/:id/cancel', requireAuth, async (req, res, next) => {
  const parsedId = bookingIdParamSchema.safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: 'Invalid booking id' });
    return;
  }

  let client: PoolClient | undefined;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    // Scope the lock to the caller: a row owned by someone else is never locked.
    const bookingResult = await client.query<{
      id: string;
      user_id: string;
      event_id: string;
      seat_id: string;
      status: string;
    }>(
      `SELECT id, user_id, event_id, seat_id, status
       FROM bookings
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [parsedId.data, req.user!.id],
    );

    const booking = bookingResult.rows[0];
    if (!booking) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    if (booking.status !== 'confirmed') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'Booking is already cancelled' });
      return;
    }

    const { rows } = await client.query(
      `UPDATE bookings
       SET status = 'cancelled'
       WHERE id = $1
       RETURNING id, user_id, event_id, seat_id, status, created_at`,
      [parsedId.data],
    );

    await client.query(
      `UPDATE seats
       SET status = 'available'
       WHERE id = $1`,
      [booking.seat_id],
    );

    await client.query('COMMIT');
    res.status(200).json({ booking: rows[0] });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    next(err);
  } finally {
    client?.release();
  }
});
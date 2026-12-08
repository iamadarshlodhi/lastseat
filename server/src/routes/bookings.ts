import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validateBody } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';

export const bookingsRouter = Router();

const createBookingSchema = z.object({
  eventId: z.number().int().positive(),
  seatId: z.number().int().positive(),
});

const bookAnySeatSchema = z.object({
  eventId: z.number().int().positive(),
});

function isSeatTakenError(err: unknown): boolean {
  return (
    (err as { constraint?: string }).constraint ===
    'bookings_one_confirmed_per_seat'
  );
}

// Approach 1: lock the seat row, then check, then update.
bookingsRouter.post(
  '/',
  requireAuth,
  validateBody(createBookingSchema),
  async (req, res, next) => {
    const { eventId, seatId } = req.body as z.infer<typeof createBookingSchema>;
    let client: PoolClient | undefined;

    try {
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
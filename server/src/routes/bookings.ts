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

      const seatResult = await client.query<{
        id: string;
        event_id: string;
        status: string;
      }>('SELECT id, event_id, status FROM seats WHERE id = $1 FOR UPDATE', [
        seatId,
      ]);

      const seat = seatResult.rows[0];
      if (!seat || String(seat.event_id) !== String(eventId)) {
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
      next(err);
    } finally {
      client?.release();
    }
  },
);
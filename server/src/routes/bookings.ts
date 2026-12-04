import { Router } from 'express';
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
    try {
      const { eventId, seatId } = req.body as z.infer<typeof createBookingSchema>;

      const seatResult = await pool.query<{
        id: string;
        event_id: string;
        status: string;
      }>('SELECT id, event_id, status FROM seats WHERE id = $1', [seatId]);

      const seat = seatResult.rows[0];
      if (!seat || String(seat.event_id) !== String(eventId)) {
        res.status(404).json({ error: 'Seat not found for this event' });
        return;
      }

      if (seat.status !== 'available') {
        res.status(409).json({ error: 'Seat is already booked' });
        return;
      }

      await pool.query("UPDATE seats SET status = 'booked' WHERE id = $1", [
        seatId,
      ]);

      const { rows } = await pool.query(
        `INSERT INTO bookings (user_id, event_id, seat_id)
         VALUES ($1, $2, $3)
         RETURNING id, user_id, event_id, seat_id, status, created_at`,
        [req.user!.id, eventId, seatId],
      );

      res.status(201).json({ booking: rows[0] });
    } catch (err) {
      next(err);
    }
  },
);
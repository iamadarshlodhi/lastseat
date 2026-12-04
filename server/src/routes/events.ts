import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validateParams } from '../middleware/validate.js';

export const eventsRouter = Router();

const eventIdSchema = z.object({
  id: z.string().regex(/^\d+$/, 'Event ID must be a positive integer'),
});

eventsRouter.get('/', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, venue, starts_at, sale_opens_at, total_seats, created_at
       FROM events
       ORDER BY starts_at ASC`,
    );
    res.json({ events: rows });
  } catch (err) {
    next(err);
  }
});

eventsRouter.get('/:id', validateParams(eventIdSchema), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT
         e.id,
         e.name,
         e.venue,
         e.starts_at,
         e.sale_opens_at,
         e.total_seats,
         e.created_at,
         COUNT(s.id) FILTER (WHERE s.status = 'available')::int AS available_seats
       FROM events e
       LEFT JOIN seats s ON s.event_id = e.id
       WHERE e.id = $1
       GROUP BY e.id`,
      [req.params.id],
    );

    if (rows.length === 0) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }

    res.json({ event: rows[0] });
  } catch (err) {
    next(err);
  }
});

eventsRouter.get(
  '/:id/seats',
  validateParams(eventIdSchema),
  async (req, res, next) => {
    try {
      const eventCheck = await pool.query(
        'SELECT id FROM events WHERE id = $1',
        [req.params.id],
      );

      if (eventCheck.rows.length === 0) {
        res.status(404).json({ error: 'Event not found' });
        return;
      }

      const { rows } = await pool.query(
        `SELECT id, event_id, label, status
         FROM seats
         WHERE event_id = $1
         ORDER BY id ASC`,
        [req.params.id],
      );

      res.json({ seats: rows });
    } catch (err) {
      next(err);
    }
  },
);
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validateParams } from '../middleware/validate.js';
import { redis } from '../redis/client.js';
import { holdKey } from '../redis/holds.js';
import { getOrSet, cacheKeys } from '../redis/cache.js';

export const eventsRouter = Router();

const eventIdSchema = z.object({
  id: z.string().regex(/^\d+$/, 'Event ID must be a positive integer'),
});

eventsRouter.get('/', async (_req, res, next) => {
  try {
    const events = await getOrSet(cacheKeys.eventList(), 60, async () => {
      const { rows } = await pool.query(
        `SELECT id, name, venue, starts_at, sale_opens_at, total_seats, created_at
         FROM events
         ORDER BY starts_at ASC`,
      );
      return rows;
    });
    res.json({ events });
  } catch (err) {
    next(err);
  }
});

eventsRouter.get('/:id', validateParams(eventIdSchema), async (req, res, next) => {
  try {
    const eventId = Number(req.params.id); // '01' and '1' must share one cache key

    const event = await getOrSet(cacheKeys.event(eventId), 30, async () => {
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
        [eventId],
      );
      return rows[0] ?? null; // null is never cached, so a missing event always asks the database
    });

    if (!event) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }

    res.json({ event });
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

      const { rows } = await pool.query<{
        id: string;
        event_id: string;
        label: string;
        status: string;
      }>(
        `SELECT id, event_id, label, status
         FROM seats
         WHERE event_id = $1
         ORDER BY id ASC`,
        [req.params.id],
      );

      // Overlay holds with ONE MGET for the whole event. Redis trouble must not
      // break the seat map, so on any error we fall back to database statuses.
      // Never expose who holds a seat: only the status changes.
      let seats = rows;
      try {
        const eventId = Number(req.params.id); // '01' and '1' must give the same key
        const keys = rows.map((s) => holdKey(eventId, s.id));
        if (keys.length > 0) {
          const owners = await redis.mget(keys);
          seats = rows.map((s, i) =>
            s.status === 'available' && owners[i] !== null
              ? { ...s, status: 'held' }
              : s,
          );
        }
      } catch {
        // fall back to database statuses
      }

      res.json({ seats });
    } catch (err) {
      next(err);
    }
  },
);
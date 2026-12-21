import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { acquireHolds, maxActiveHolds, releaseHoldIfOwner } from '../redis/holds.js';
import { requireAuth } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { validateBody, validateParams } from '../middleware/validate.js';

// mergeParams lets this router see :eventId from the mount path in app.ts
export const holdsRouter = Router({ mergeParams: true });

const holdsLimiter = rateLimit({ name: 'holds', windowMs: 60_000, limit: 20, by: 'user' });

const eventParamsSchema = z.object({
  eventId: z.string().regex(/^\d+$/, 'Event ID must be a positive integer'),
});

const holdParamsSchema = z.object({
  eventId: z.string().regex(/^\d+$/, 'Event ID must be a positive integer'),
  seatId: z.string().regex(/^\d+$/, 'Seat ID must be a positive integer'),
});

const createHoldsSchema = z.object({
  seatIds: z
    .array(z.number().int().positive())
    .min(1)
    .max(4)
    .refine((ids) => new Set(ids).size === ids.length, 'Seat ids must be unique'),
});

holdsRouter.post(
  '/',
  requireAuth,
  holdsLimiter,
  validateParams(eventParamsSchema),
  validateBody(createHoldsSchema),
  async (req, res, next) => {
    try {
      const eventId = Number(req.params.eventId);
      const { seatIds } = req.body as z.infer<typeof createHoldsSchema>;
      const userId = req.user!.id;

      // 1. Every seat must exist for this event and be available in the database.
      const { rows } = await pool.query<{ id: string; status: string }>(
        'SELECT id, status FROM seats WHERE event_id = $1 AND id = ANY($2::bigint[])',
        [eventId, seatIds],
      );

      if (rows.length !== seatIds.length) {
        res.status(404).json({ error: 'One or more seats not found for this event' });
        return;
      }
      if (rows.some((s) => s.status !== 'available')) {
        res.status(409).json({ error: 'One or more seats are already booked' });
        return;
      }

      // 2. One atomic Redis step: the held-by-someone-else check, the cap check
      // and the writes, all or nothing.
      const result = await acquireHolds(userId, eventId, seatIds);

      if (!result.ok) {
        if (result.reason === 'cap') {
          res.status(409).json({
            error: `You can hold at most ${maxActiveHolds()} seats at a time`,
          });
        } else {
          res.status(409).json({ error: 'One or more seats are held by someone else' });
        }
        return;
      }

      // 3. Report the real remaining time for each hold.
      const now = Date.now();
      const holds = seatIds.map((seatId, i) => ({
        seatId,
        expiresAt: new Date(now + result.pttls[i]).toISOString(),
      }));

      res.status(201).json({ holds });
    } catch (err) {
      next(err);
    }
  },
);

// DELETE /api/events/:eventId/holds/:seatId
// Release my own hold. Idempotent: releasing a hold that is already gone is fine.
holdsRouter.delete(
  '/:seatId',
  requireAuth,
  validateParams(holdParamsSchema),
  async (req, res, next) => {
    try {
      const result = await releaseHoldIfOwner(
        String(req.params.eventId),
        String(req.params.seatId),
        String(req.user!.id),
      );

      if (result === -1) {
        res.status(409).json({ error: 'Seat is held by someone else' });
        return;
      }

      // 1 = released now, 0 = nothing to release: both mean "no hold of mine remains"
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  },
);
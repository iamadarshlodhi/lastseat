import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { redis } from '../redis/client.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateParams } from '../middleware/validate.js';
import { rateLimit } from '../middleware/rateLimit.js';
import {
  holdKey,
  holdMember,
  holdTtlSeconds,
  releaseHoldIfOwner,
  userHoldsKey,
  maxActiveHolds
} from '../redis/holds.js';

const holdsLimiter = rateLimit({ name: 'holds', windowMs: 60_000, limit: 20, by: 'user' });

// mergeParams lets this router see :eventId from the mount path in app.ts
export const holdsRouter = Router({ mergeParams: true });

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
    const eventId = Number(req.params.eventId);
    const { seatIds } = req.body as z.infer<typeof createHoldsSchema>;
    const userId = req.user!.id;
    const ttl = holdTtlSeconds();

    // Keys THIS request created. Only these are undone on failure.
    const created: string[] = [];

    try {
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

      // 1b. Cap how many seats one user can hold at once, so nobody hoards the map.
      // Seats I already hold don't count again, so re-holding stays allowed.
      const activeNow = new Set(
        await redis.zrangebyscore(userHoldsKey(userId), Date.now(), '+inf'),
      );
      const newSeats = seatIds.filter(
        (seatId) => !activeNow.has(holdMember(eventId, seatId)),
      );
      if (activeNow.size + newSeats.length > maxActiveHolds()) {
        res.status(409).json({
          error: `You can hold at most ${maxActiveHolds()} seats at a time`,
        });
        return;
      }
      
      // 2. Acquire each seat in Redis: SET NX is atomic, the loser gets null.
      const keys: string[] = [];
      let conflict = false;

      for (const seatId of seatIds) {
        const key = holdKey(eventId, seatId);
        const ok = await redis.set(key, userId, 'EX', ttl, 'NX');

        if (ok === 'OK') {
          created.push(key);
          keys.push(key);
        } else if ((await redis.get(key)) === userId) {
          keys.push(key); // already my hold: keep it, TTL unchanged
        } else {
          // someone else's hold (or it expired a moment ago): treat as taken
          conflict = true;
          break;
        }
      }

      if (conflict) {
        if (created.length > 0) {
          await redis.del(...created);
        }
        res.status(409).json({ error: 'One or more seats are held by someone else' });
        return;
      }

      // 3. Report the real remaining time for each hold.
      const pttls = await Promise.all(keys.map((key) => redis.pttl(key)));
      const now = Date.now();
      const holds = seatIds.map((seatId, i) => ({
        seatId,
        expiresAt: new Date(now + Math.max(pttls[i], 0)).toISOString(),
      }));

      // 4. Record them in my own index so GET /api/holds/me can list them.
      const indexKey = userHoldsKey(userId);
      const entries = seatIds.flatMap((seatId, i) => [
        now + Math.max(pttls[i], 0),
        holdMember(eventId, seatId),
      ]);
      const indexed = await redis
        .multi()
        .zadd(indexKey, ...entries)
        .pexpire(indexKey, ttl * 1000 + 60_000)
        .exec();
      if (!indexed || indexed.some(([err]) => err)) {
        throw new Error('Connection is closed'); // the catch below undoes this request's holds
      }

      res.status(201).json({ holds });
    } catch (err) {
      // e.g. Redis dropped midway: do not leave half a request holding seats
      if (created.length > 0) {
        await redis.del(...created).catch(() => {});
      }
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
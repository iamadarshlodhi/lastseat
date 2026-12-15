import { Router } from 'express';
import { redis } from '../redis/client.js';
import { holdKey, userHoldsKey } from '../redis/holds.js';
import { requireAuth } from '../middleware/auth.js';

export const myHoldsRouter = Router();

// GET /api/holds/me: my active holds across all events.
myHoldsRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const userId = req.user!.id;
    const indexKey = userHoldsKey(userId);
    const now = Date.now();

    // Drop index entries that have already expired.
    await redis.zremrangebyscore(indexKey, '-inf', now);

    // What is left comes back as [member, score, member, score, ...].
    const raw = await redis.zrange(indexKey, 0, -1, 'WITHSCORES');
    const entries: { member: string; expiresAtMs: number }[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      entries.push({ member: raw[i], expiresAtMs: Number(raw[i + 1]) });
    }

    if (entries.length === 0) {
      res.json({ holds: [] });
      return;
    }

    // The index is only a hint. Confirm each seat is really still held by me.
    const owners = await redis.mget(
      entries.map((entry) => {
        const [eventId, seatId] = entry.member.split(':');
        return holdKey(eventId, seatId);
      }),
    );

    const holds: { eventId: number; seatId: number; expiresAt: string }[] = [];
    const stale: string[] = [];

    entries.forEach((entry, i) => {
      if (owners[i] === userId) {
        const [eventId, seatId] = entry.member.split(':').map(Number);
        holds.push({
          eventId,
          seatId,
          expiresAt: new Date(entry.expiresAtMs).toISOString(),
        });
      } else {
        stale.push(entry.member); // released, booked or taken over: forget it
      }
    });

    if (stale.length > 0) {
      await redis.zrem(indexKey, ...stale).catch(() => {});
    }

    res.json({ holds });
  } catch (err) {
    next(err);
  }
});
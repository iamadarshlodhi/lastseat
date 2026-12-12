import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { slidingWindow } from '../redis/rateLimit.js';

interface RateLimitOptions {
  name: string; // part of the Redis key, so each limiter has its own counter
  windowMs: number;
  limit: number;
  by: 'user' | 'ip';
}

export function rateLimit({ name, windowMs, limit, by }: RateLimitOptions): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // Read at request time (not import time) so tests can switch it on and off.
    if (process.env.RATE_LIMIT_DISABLED === 'true') {
      next();
      return;
    }

    let id: string;
    if (by === 'user') {
      if (!req.user?.id) {
        // A user limiter placed before requireAuth is a coding mistake, so be loud.
        next(new Error(`rateLimit "${name}" uses by: 'user' but ran before requireAuth`));
        return;
      }
      id = req.user.id;
    } else {
      id = req.ip ?? 'unknown';
    }

    try {
      const result = await slidingWindow(`rl:${name}:${by}:${id}`, windowMs, limit);

      res.setHeader('RateLimit-Limit', String(limit));
      res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - result.count)));

      if (!result.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        res.status(429).json({ error: 'Too many requests', retryAfterSeconds });
        return;
      }
    } catch (err) {
      // Fail open: if Redis is down we let the request through. A limiter is a
      // protective extra. Blocking all logins and bookings because the limiter's
      // store is down would be a bigger outage than the abuse it prevents.
      console.error(`rate limiter unavailable (${name}):`, (err as Error).message);
    }

    next();
  };
}
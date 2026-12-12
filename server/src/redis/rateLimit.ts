import crypto from 'node:crypto';
import { redis } from './client.js';

// Sliding window log in one atomic script.
// KEYS[1] = counter key; ARGV = window (ms), limit, unique member id.
// Uses Redis TIME so every app instance shares one clock.
// Returns { allowed (1/0), requests in window, retryAfterMs }.
const SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])

redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
local count = redis.call('ZCARD', KEYS[1])

if count >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  local retryAfter = window - (now - tonumber(oldest[2]))
  return { 0, count, retryAfter }
end

redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return { 1, count + 1, 0 }
`;

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterMs: number;
}

export async function slidingWindow(
  key: string,
  windowMs: number,
  limit: number,
): Promise<RateLimitResult> {
  const [allowed, count, retryAfterMs] = (await redis.eval(
    SCRIPT,
    1,
    key,
    windowMs,
    limit,
    crypto.randomUUID(), // unique member so two requests in one millisecond both count
  )) as [number, number, number];

  return { allowed: allowed === 1, count, retryAfterMs };
}
import jwt from 'jsonwebtoken';
import { redis } from '../src/redis/client';
import { holdKey } from '../src/redis/holds';

// Read the user id out of a "token=..." cookie made by createUserCookies.
export function userIdFromCookie(cookie: string): string {
  const payload = jwt.decode(cookie.replace(/^token=/, '')) as { id?: string } | null;
  if (!payload?.id) {
    throw new Error('Could not read a user id from the cookie');
  }
  return payload.id;
}

// Write a hold directly, as if POST /holds had succeeded.
export async function holdSeatFor(
  cookie: string,
  eventId: number,
  seatId: number,
  ttlSeconds = 600,
): Promise<void> {
  await redis.set(holdKey(eventId, seatId), userIdFromCookie(cookie), 'EX', ttlSeconds);
}
import { redis } from './client.js';

// Key format and TTL live in one place so every route uses the same ones.
export function holdKey(eventId: number | string, seatId: number | string): string {
  return `hold:${eventId}:${seatId}`;
}

export function holdTtlSeconds(): number {
  return Number(process.env.HOLD_TTL_SECONDS) || 600;
}

export function maxActiveHolds(): number {
  return Number(process.env.MAX_ACTIVE_HOLDS) || 8;
}

// Per-user index of holds: a sorted set. Score = expiry time in ms, member = eventId:seatId.
export function userHoldsKey(userId: string): string {
  return `userholds:${userId}`;
}

export function holdMember(eventId: number | string, seatId: number | string): string {
  return `${eventId}:${seatId}`;
}

// Atomic compare-and-delete. Redis runs a Lua script as one uninterrupted
// step, so no other client can change the key between the check and the delete.
// KEYS[1] = hold key, KEYS[2] = the caller's index, ARGV[1] = caller id, ARGV[2] = index member.
// Returns: 1 = released, 0 = no hold existed, -1 = held by someone else.
const RELEASE_SCRIPT = `
local v = redis.call('get', KEYS[1])
if not v then
  redis.call('zrem', KEYS[2], ARGV[2])
  return 0
end
if v == ARGV[1] then
  redis.call('del', KEYS[1])
  redis.call('zrem', KEYS[2], ARGV[2])
  return 1
end
return -1
`;

export async function releaseHoldIfOwner(
  eventId: number | string,
  seatId: number | string,
  userId: string,
): Promise<1 | 0 | -1> {
  const result = await redis.eval(
    RELEASE_SCRIPT,
    2,
    holdKey(eventId, seatId),
    userHoldsKey(userId),
    userId,
    holdMember(eventId, seatId),
  );
  return result as 1 | 0 | -1;
}
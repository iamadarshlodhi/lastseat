import { redis } from './client.js';

// Key format and TTL live in one place so every route uses the same ones.
export function holdKey(eventId: number | string, seatId: number | string): string {
  return `hold:${eventId}:${seatId}`;
}

export function holdTtlSeconds(): number {
  return Number(process.env.HOLD_TTL_SECONDS) || 600;
}

// Atomic compare-and-delete. Redis runs a Lua script as one uninterrupted
// step, so no other client can change the key between the check and the delete.
// Returns: 1 = released, 0 = no hold existed, -1 = held by someone else.
const RELEASE_SCRIPT = `
local v = redis.call('get', KEYS[1])
if not v then return 0 end
if v == ARGV[1] then
  redis.call('del', KEYS[1])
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
    1,
    holdKey(eventId, seatId),
    userId,
  );
  return result as 1 | 0 | -1;
}
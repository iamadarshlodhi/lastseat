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

// Takes ALL the requested seats for one user in a single atomic step, or none.
// Redis runs a script without letting any other command in between, so the
// checks and the writes below can never interleave with another request.
// KEYS[1] = my index (sorted set), KEYS[2..] = the hold key of each seat.
// ARGV[1] = my user id, ARGV[2] = hold TTL (seconds), ARGV[3] = max active holds,
// ARGV[4] = now (ms), ARGV[5..] = the index member for each seat.
// Returns { 1, pttl1, pttl2, ... } on success,
//         { -1 } if a seat is held by someone else,
//         { -2, active } if the cap would be exceeded.
const HOLD_SCRIPT = `
local userId = ARGV[1]
local ttl = tonumber(ARGV[2])
local maxHolds = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
local seatCount = #KEYS - 1

-- 1. Which seats are already mine, and is anything held by someone else?
local mine = {}
local fresh = 0
for i = 1, seatCount do
  local owner = redis.call('GET', KEYS[i + 1])
  if owner == userId then
    mine[i] = true
  elseif owner then
    return { -1 }
  else
    fresh = fresh + 1
  end
end

-- 2. The cap counts my active holds plus the new ones I am asking for.
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local active = redis.call('ZCARD', KEYS[1])
if active + fresh > maxHolds then
  return { -2, active }
end

-- 3. Take the free seats (seats I already hold keep their original expiry).
local result = { 1 }
for i = 1, seatCount do
  local key = KEYS[i + 1]
  if not mine[i] then
    redis.call('SET', key, userId, 'EX', ttl)
  end
  local pttl = redis.call('PTTL', key)
  if pttl < 0 then
    pttl = 0
  end
  redis.call('ZADD', KEYS[1], now + pttl, ARGV[4 + i])
  result[#result + 1] = pttl
end
redis.call('PEXPIRE', KEYS[1], ttl * 1000 + 60000)
return result
`;

export type HoldResult =
  | { ok: true; pttls: number[] }
  | { ok: false; reason: 'held-by-other' }
  | { ok: false; reason: 'cap' };

export async function acquireHolds(
  userId: string,
  eventId: number | string,
  seatIds: number[],
): Promise<HoldResult> {
  const keys = [userHoldsKey(userId), ...seatIds.map((seatId) => holdKey(eventId, seatId))];
  const members = seatIds.map((seatId) => holdMember(eventId, seatId));

  const reply = (await redis.eval(
    HOLD_SCRIPT,
    keys.length,
    ...keys,
    userId,
    holdTtlSeconds(),
    maxActiveHolds(),
    Date.now(),
    ...members,
  )) as number[];

  if (reply[0] === -1) {
    return { ok: false, reason: 'held-by-other' };
  }
  if (reply[0] === -2) {
    return { ok: false, reason: 'cap' };
  }
  return { ok: true, pttls: reply.slice(1) };
}

// Atomic compare-and-delete, so a late release can never delete someone else's hold.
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
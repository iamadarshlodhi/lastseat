import crypto from 'node:crypto';
import { redis } from './client.js';

// All cache keys live here, so a route and its invalidation always agree.
export const cacheKeys = {
  eventList: () => 'cache:events:list',
  event: (id: number | string) => `cache:event:${id}`,
};

const LOCK_MS = 5000; // a crashed loader's lock frees itself after this
const WAIT_STEP_MS = 50;
const WAIT_ATTEMPTS = 20; // waiters give up after about 1 second

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type CacheRead<T> =
  | { status: 'hit'; value: T }
  | { status: 'miss' }
  | { status: 'error' };

async function readCache<T>(key: string): Promise<CacheRead<T>> {
  try {
    const cached = await redis.get(key);
    if (cached === null) {
      return { status: 'miss' };
    }
    return { status: 'hit', value: JSON.parse(cached) as T };
  } catch (err) {
    console.error(`cache read failed (${key}):`, (err as Error).message);
    return { status: 'error' };
  }
}

// Delete the lock only if it is still mine (the same idea as releasing a hold).
const UNLOCK_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

// Cache-aside with stampede protection.
export async function getOrSet<T>(
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>,
): Promise<T> {
  // 1. Try the cache.
  const first = await readCache<T>(key);
  if (first.status === 'hit') {
    return first.value;
  }
  if (first.status === 'error') {
    return loader(); // Redis is unavailable: skip the cache entirely
  }

  // 2. Miss: try to become the one request that loads the value.
  const lockKey = `lock:${key}`;
  const token = crypto.randomUUID();
  let gotLock = false;
  try {
    gotLock = (await redis.set(lockKey, token, 'PX', LOCK_MS, 'NX')) === 'OK';
  } catch {
    // treat as "no lock" and fall through
  }

  // 2b. Double-check: another request may have filled the cache between my
  // first read and winning the lock. Without this the loader could run twice.
  if (gotLock) {
    const second = await readCache<T>(key);
    if (second.status === 'hit') {
      await redis.eval(UNLOCK_SCRIPT, 1, lockKey, token).catch(() => {});
      return second.value;
    }
  }

  // 3. Everyone who lost the race waits for the winner to fill the cache.
  if (!gotLock) {
    for (let i = 0; i < WAIT_ATTEMPTS; i++) {
      await sleep(WAIT_STEP_MS);
      const again = await readCache<T>(key);
      if (again.status === 'hit') {
        return again.value;
      }
      if (again.status === 'error') {
        break;
      }
    }
    // Still nothing after the wait: load it ourselves rather than fail.
  }

  // 4. Load from the database and store the result.
  try {
    const value = await loader();

    // null/undefined ("not found") is never cached.
    if (value !== null && value !== undefined) {
      try {
        await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
      } catch (err) {
        console.error(`cache write failed (${key}):`, (err as Error).message);
      }
    }

    return value;
  } finally {
    if (gotLock) {
      await redis.eval(UNLOCK_SCRIPT, 1, lockKey, token).catch(() => {});
    }
  }
}

// Delete cached values that a seat change makes stale. Best effort: if Redis is
// down, the TTL still limits how stale the cached count can get.
export async function invalidateEvent(eventId: number | string): Promise<void> {
  try {
    await redis.del(cacheKeys.event(eventId));
  } catch (err) {
    console.error(`cache invalidation failed (event ${eventId}):`, (err as Error).message);
  }
}
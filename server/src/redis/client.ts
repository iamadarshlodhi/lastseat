import { Redis } from 'ioredis';

const url = process.env.REDIS_URL;
if (!url) {
  throw new Error('REDIS_URL is not set');
}

// Fail fast when Redis is unreachable instead of hanging the request.
export const redis = new Redis(url, {
  maxRetriesPerRequest: 1,
  commandTimeout: 1000, // a command gives up after about 1 second
  retryStrategy: (times) => Math.min(times * 200, 2000), // keep reconnecting in the background
});

// Without a listener, an error event would crash the process.
redis.on('error', (err) => {
  console.error('redis error:', err.message);
});
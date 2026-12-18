import { Queue } from 'bullmq';

export const EMAIL_QUEUE = 'emails';

const ENQUEUE_TIMEOUT_MS = 2000;

// BullMQ makes its own Redis connections from plain options, so we parse REDIS_URL.
// (We do not reuse the app's Redis client: BullMQ needs different settings.)
function baseOptions() {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
  return {
    host: url.hostname,
    port: Number(url.port) || 6379,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
  };
}

// The worker blocks waiting for jobs, so BullMQ requires retries to be unlimited.
export function workerConnection() {
  return { ...baseOptions(), maxRetriesPerRequest: null as null };
}

function producerConnection() {
  return { ...baseOptions(), maxRetriesPerRequest: 1, commandTimeout: 2000 };
}

// BullMQ waits for its Redis connection before sending a command and retries
// forever, so add() can hang when Redis is unreachable. A web request must
// never wait on that, so every enqueue gets a hard time limit.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('queue timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

let queue: Queue | undefined;
let lastErrorLog = 0;

function getEmailQueue(): Queue {
  if (!queue) {
    queue = new Queue(EMAIL_QUEUE, { connection: producerConnection() });
    // Without a listener BullMQ prints every reconnect error. Log one line per 10 s.
    queue.on('error', (err) => {
      const now = Date.now();
      if (now - lastErrorLog > 10_000) {
        lastErrorLog = now;
        console.error(
          'email queue connection error:',
          (err as { code?: string }).code ?? err.message,
        );
      }
    });
  }
  return queue;
}

export async function closeEmailQueue(): Promise<void> {
  if (queue) {
    await queue.close();
    queue = undefined;
  }
}

// One job per booking: the job id is derived from the booking id, so adding the
// same booking twice does nothing the second time (BullMQ ignores duplicate ids).
export async function enqueueBookingConfirmation(bookingId: string | number): Promise<void> {
  await withTimeout(
    getEmailQueue().add(
      'booking-confirmed',
      { bookingId: String(bookingId) },
      {
        jobId: `booking-confirmed-${bookingId}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    ),
    ENQUEUE_TIMEOUT_MS,
  );
}
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import { Queue, Worker } from 'bullmq';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { redis } from '../src/redis/client';
import { EMAIL_QUEUE, closeEmailQueue, enqueueBookingConfirmation, workerConnection } from '../src/queue/emailQueue';
import { sendBookingConfirmation } from '../src/queue/sendConfirmation';
import { resetDatabase, createUserCookies } from './helpers';
import { holdSeatFor } from './holdHelpers';

const MAILPIT = 'http://localhost:8025/api/v1';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A queue handle for inspecting jobs (a separate connection, like a monitoring tool).
const inspector = new Queue(EMAIL_QUEUE, { connection: workerConnection() });

async function clearMailbox() {
  await fetch(`${MAILPIT}/messages`, { method: 'DELETE' });
}

async function messages(): Promise<{ Subject: string; To: { Address: string }[] }[]> {
  const res = await fetch(`${MAILPIT}/messages`);
  return (await res.json()).messages ?? [];
}

async function bookSeat(cookie: string, eventId: number, seatId: number) {
  await holdSeatFor(cookie, eventId, seatId);
  return request(app).post('/api/bookings').set('Cookie', cookie).send({ eventId, seatId });
}

beforeEach(async () => {
  await resetDatabase(); // also clears Redis db 1, including the queue
  await clearMailbox();
});

afterAll(async () => {
  await closeEmailQueue();
  await inspector.close();
});

describe('queueing a confirmation', () => {
  it('a booking adds exactly one job for that booking', async () => {
    const [a] = await createUserCookies(1);
    const res = await bookSeat(a, 1, 1);
    expect(res.status).toBe(201);

    const jobs = await inspector.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe('booking-confirmed');
    expect(jobs[0].data.bookingId).toBe(String(res.body.booking.id));
  });

  it('adding the same booking twice does not create a second job', async () => {
    await enqueueBookingConfirmation(42);
    await enqueueBookingConfirmation(42);

    const jobs = await inspector.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs).toHaveLength(1);
  });

  it('a booking still succeeds when the queue hangs or fails', async () => {
    const [a, b] = await createUserCookies(2);

    // Case 1: the queue never answers (Redis unreachable). The request must not wait.
    const add = vi.spyOn(Queue.prototype, 'add').mockImplementation(() => new Promise(() => {}));
    const started = Date.now();
    const res1 = await bookSeat(a, 1, 1);
    expect(res1.status).toBe(201);
    expect(Date.now() - started).toBeLessThan(6000);
    expect(add).toHaveBeenCalled();

    // Case 2: the queue throws at once.
    add.mockRejectedValue(new Error('queue exploded'));
    const res2 = await bookSeat(b, 1, 2);
    expect(res2.status).toBe(201);

    add.mockRestore();
  });
});

describe('sending the confirmation', () => {
  it('sends the right email to the booker', async () => {
    const [a] = await createUserCookies(1);
    const res = await bookSeat(a, 1, 1);

    await sendBookingConfirmation(String(res.body.booking.id));

    const sent = await messages();
    expect(sent).toHaveLength(1);
    expect(sent[0].Subject).toContain('Booking confirmed');
    expect(sent[0].To[0].Address).toBe('user1@test.local');
  });

  it('does not email for a cancelled booking', async () => {
    const [a] = await createUserCookies(1);
    const res = await bookSeat(a, 1, 1);
    await pool.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [res.body.booking.id]);

    await sendBookingConfirmation(String(res.body.booking.id));
    expect(await messages()).toHaveLength(0);
  });

  it('does nothing for a booking that no longer exists', async () => {
    await sendBookingConfirmation('999999');
    expect(await messages()).toHaveLength(0);
  });
});

describe('the worker', () => {
  it('retries a failing job and succeeds on a later attempt', async () => {
    let calls = 0;
    const worker = new Worker(
      EMAIL_QUEUE,
      async () => {
        calls++;
        if (calls < 3) {
          throw new Error('smtp down');
        }
      },
      { connection: workerConnection() },
    );

    try {
      // A fast backoff so the test does not wait for the real 1 second, 2 second, ... delays.
      await inspector.add('booking-confirmed', { bookingId: '1' }, {
        jobId: 'retry-test',
        attempts: 5,
        backoff: { type: 'fixed', delay: 50 },
      });

      await vi.waitFor(() => expect(calls).toBe(3), { timeout: 5000, interval: 50 });
      await vi.waitFor(async () => {
        const job = await inspector.getJob('retry-test');
        expect(await job?.isCompleted()).toBe(true);
      }, { timeout: 5000, interval: 50 });
    } finally {
      await worker.close();
    }
  });

  it('keeps a job that fails every time and gives up after the last attempt', async () => {
    const worker = new Worker(
      EMAIL_QUEUE,
      async () => {
        throw new Error('always fails');
      },
      { connection: workerConnection() },
    );

    try {
      await inspector.add('booking-confirmed', { bookingId: '1' }, {
        jobId: 'always-fails',
        attempts: 2,
        backoff: { type: 'fixed', delay: 50 },
      });

      await vi.waitFor(async () => {
        const job = await inspector.getJob('always-fails');
        expect(await job?.isFailed()).toBe(true);
        expect(job?.attemptsMade).toBe(2);
      }, { timeout: 5000, interval: 50 });
    } finally {
      await worker.close();
    }
  });
});
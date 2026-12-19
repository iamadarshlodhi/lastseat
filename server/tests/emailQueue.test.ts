import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import { Queue, Worker } from 'bullmq';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { EMAIL_QUEUE, closeEmailQueue, enqueueBookingConfirmation, workerConnection } from '../src/queue/emailQueue';
import { sendBookingConfirmation } from '../src/queue/sendConfirmation';
import { resetDatabase, createUserCookies } from './helpers';
import { holdSeatFor } from './holdHelpers';
import { relayOutbox } from '../src/queue/outboxRelay';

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

describe('the outbox', () => {
  it('a booking writes exactly one outbox row for that booking', async () => {
    const [a] = await createUserCookies(1);
    const res = await bookSeat(a, 1, 1);
    expect(res.status).toBe(201);

    const { rows } = await pool.query('SELECT type, payload, processed_at FROM outbox');
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe('booking-confirmed');
    expect(rows[0].payload).toEqual({ bookingId: String(res.body.booking.id) });
    expect(rows[0].processed_at).toBeNull();

    // The route no longer talks to the queue: there is no job yet.
    expect(await inspector.getJobs(['waiting', 'delayed', 'active'])).toHaveLength(0);
  });

  it('a failed booking leaves no outbox row behind', async () => {
    const [a] = await createUserCookies(1);
    // no hold, so the booking is refused before anything is written
    const res = await request(app)
      .post('/api/bookings')
      .set('Cookie', a)
      .send({ eventId: 1, seatId: 1 });
    expect(res.status).toBe(409);

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM outbox');
    expect(rows[0].n).toBe(0);
  });

  it('the booking and its outbox row are saved together or not at all', async () => {
    const [a] = await createUserCookies(1);
    await holdSeatFor(a, 1, 1);
    // Make the outbox insert fail, as a crash between the two writes would.
    await pool.query('ALTER TABLE outbox RENAME TO outbox_broken');
    try {
      const res = await request(app)
        .post('/api/bookings')
        .set('Cookie', a)
        .send({ eventId: 1, seatId: 1 });
      expect(res.status).toBe(500);
    } finally {
      await pool.query('ALTER TABLE outbox_broken RENAME TO outbox');
    }

    const bookings = await pool.query('SELECT count(*)::int AS n FROM bookings');
    expect(bookings.rows[0].n).toBe(0); // the booking was rolled back too
    const seat = await pool.query('SELECT status FROM seats WHERE id = 1');
    expect(seat.rows[0].status).toBe('available');
  });
});

describe('the relay', () => {
  it('moves unprocessed rows onto the queue and marks them processed', async () => {
    await pool.query(
      `INSERT INTO outbox (type, payload) VALUES
         ('booking-confirmed', '{"bookingId":"101"}'),
         ('booking-confirmed', '{"bookingId":"102"}')`,
    );

    expect(await relayOutbox()).toBe(2);

    const jobs = await inspector.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs.map((j) => j.data.bookingId).sort()).toEqual(['101', '102']);

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM outbox WHERE processed_at IS NULL');
    expect(rows[0].n).toBe(0);
  });

  it('does nothing when there is nothing to do, and never relays a row twice', async () => {
    await pool.query(`INSERT INTO outbox (type, payload) VALUES ('booking-confirmed', '{"bookingId":"103"}')`);

    expect(await relayOutbox()).toBe(1);
    expect(await relayOutbox()).toBe(0);
    expect(await inspector.getJobs(['waiting', 'delayed', 'active'])).toHaveLength(1);
  });

  it('keeps rows in the outbox when the queue is unreachable, then delivers them later', async () => {
    await pool.query(`INSERT INTO outbox (type, payload) VALUES ('booking-confirmed', '{"bookingId":"104"}')`);

    const add = vi.spyOn(Queue.prototype, 'add').mockRejectedValue(new Error('queue down'));
    expect(await relayOutbox()).toBe(0);
    const stuck = await pool.query('SELECT count(*)::int AS n FROM outbox WHERE processed_at IS NULL');
    expect(stuck.rows[0].n).toBe(1); // still waiting

    add.mockRestore();
    expect(await relayOutbox()).toBe(1); // the queue is back: delivered
    expect(await inspector.getJobs(['waiting', 'delayed', 'active'])).toHaveLength(1);
  });

  it('adding the same booking to the queue twice still gives one job', async () => {
    await enqueueBookingConfirmation(42);
    await enqueueBookingConfirmation(42);

    const jobs = await inspector.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs).toHaveLength(1);
  });

  it('two relays running at once never handle the same row', async () => {
    const values = Array.from({ length: 30 }, (_, i) => `('booking-confirmed', '{"bookingId":"${200 + i}"}')`);
    await pool.query(`INSERT INTO outbox (type, payload) VALUES ${values.join(',')}`);

    const results = await Promise.all([relayOutbox(10), relayOutbox(10), relayOutbox(10), relayOutbox(10)]);
    expect(results.reduce((sum, n) => sum + n, 0)).toBe(30);

    const jobs = await inspector.getJobs(['waiting', 'delayed', 'active']);
    expect(new Set(jobs.map((j) => j.data.bookingId)).size).toBe(jobs.length); // no duplicates
    const left = await pool.query('SELECT count(*)::int AS n FROM outbox WHERE processed_at IS NULL');
    expect(left.rows[0].n).toBe(0);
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
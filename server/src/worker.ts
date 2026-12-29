import 'dotenv/config';
import { Worker } from 'bullmq';
import { EMAIL_QUEUE, closeEmailQueue, workerConnection } from './queue/emailQueue.js';
import { sendBookingConfirmation } from './queue/sendConfirmation.js';
import { relayOutbox } from './queue/outboxRelay.js';
import { pool } from './db/pool.js';
import { checkConfig } from './config.js';

// The worker sends email and reads the database, but never signs logins.
checkConfig({ needsJwt: false });

const RELAY_INTERVAL_MS = 1000;
const RELAY_BATCH = 20;

const worker = new Worker(
  EMAIL_QUEUE,
  async (job) => {
    if (job.name === 'booking-confirmed') {
      await sendBookingConfirmation(job.data.bookingId);
    }
  },
  { connection: workerConnection(), concurrency: 5 },
);

worker.on('completed', (job) => {
  console.log(`email job ${job.id} done`);
});

worker.on('failed', (job, err) => {
  console.error(
    `email job ${job?.id} failed (attempt ${job?.attemptsMade}/${job?.opts.attempts}): ${err.message}`,
  );
});

worker.on('error', (err) => {
  console.error('worker error:', err.message);
});

console.log('email worker started');

// The relay moves outbox rows onto the queue. Several workers can run it at
// once, because relayOutbox locks the rows it handles.
let stopping = false;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function relayLoop() {
  while (!stopping) {
    let handled = 0;
    try {
      handled = await relayOutbox(RELAY_BATCH);
    } catch (err) {
      console.error('outbox relay error:', (err as Error).message);
    }
    // A full batch means more rows are probably waiting: go again straight away.
    if (handled < RELAY_BATCH) {
      await sleep(RELAY_INTERVAL_MS);
    }
  }
}

const relayDone = relayLoop();

// Finish the work in progress before exiting, so a restart does not cut one in half.
async function shutdown() {
  stopping = true;
  await relayDone;
  await worker.close();
  await closeEmailQueue();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
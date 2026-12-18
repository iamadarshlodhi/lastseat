import 'dotenv/config';
import { Worker } from 'bullmq';
import { EMAIL_QUEUE, workerConnection } from './queue/emailQueue.js';
import { sendBookingConfirmation } from './queue/sendConfirmation.js';
import { pool } from './db/pool.js';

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

// Finish the job in progress before exiting, so a restart does not cut one in half.
async function shutdown() {
  await worker.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
import { pool } from '../db/pool.js';
import { enqueueBookingConfirmation } from './emailQueue.js';

type OutboxRow = {
  id: string;
  type: string;
  payload: { bookingId: string };
};

// Moves unprocessed outbox rows onto the queue and marks them done.
// Returns how many rows it finished. Safe to run from several workers at once:
// FOR UPDATE SKIP LOCKED means each row is handled by only one of them.
export async function relayOutbox(batchSize = 20): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query<OutboxRow>(
      `SELECT id, type, payload
       FROM outbox
       WHERE processed_at IS NULL
       ORDER BY id
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );

    const done: string[] = [];
    for (const row of rows) {
      try {
        if (row.type === 'booking-confirmed') {
          await enqueueBookingConfirmation(row.payload.bookingId);
        } else {
          console.error(`outbox row ${row.id} has unknown type "${row.type}", skipping it`);
        }
        done.push(row.id);
      } catch (err) {
        // The queue is not reachable. Stop here: the rest would fail too, and
        // the unfinished rows stay in the outbox for the next pass.
        console.error(`outbox row ${row.id} could not be queued:`, (err as Error).message);
        break;
      }
    }

    if (done.length > 0) {
      await client.query(
        'UPDATE outbox SET processed_at = now() WHERE id = ANY($1::bigint[])',
        [done],
      );
    }

    await client.query('COMMIT');
    return done.length;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
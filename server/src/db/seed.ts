import 'dotenv/config';
import { pool } from './pool';

const EVENT_NAME = 'LastSeat Launch Night';
const ROWS = 25; // labels A to Y
const SEATS_PER_ROW = 20;

async function seed() {
  const reset = process.argv.includes('--reset');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (reset) {
      await client.query(
        'TRUNCATE bookings, seats, events, users, outbox RESTART IDENTITY CASCADE',
      );
      console.log('reset: all data cleared');
    }

    const existing = await client.query(
      'SELECT id FROM events WHERE name = $1',
      [EVENT_NAME],
    );
    if (existing.rows.length > 0) {
      console.log(`skip: "${EVENT_NAME}" already exists (id ${existing.rows[0].id})`);
      await client.query('COMMIT');
      return;
    }

    const { rows } = await client.query(
      `INSERT INTO events (name, venue, starts_at, sale_opens_at, total_seats)
       VALUES ($1, 'Main Hall', now() + interval '30 days', now() - interval '1 hour', $2)
       RETURNING id`,
      [EVENT_NAME, ROWS * SEATS_PER_ROW],
    );
    const eventId = rows[0].id;

    await client.query(
      `INSERT INTO seats (event_id, label)
       SELECT $1::bigint, chr(64 + r) || c
       FROM generate_series(1, $2::int) AS r,
            generate_series(1, $3::int) AS c
       ORDER BY r, c`,
      [eventId, ROWS, SEATS_PER_ROW],
    );

    await client.query('COMMIT');
    console.log(`seeded event ${eventId} with ${ROWS * SEATS_PER_ROW} seats`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

seed()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error(err);
    await pool.end();
    process.exit(1);
  });
import 'dotenv/config';
import type { PoolClient } from 'pg';
import { pool } from './pool.js';

const dbUrl = process.env.DATABASE_URL ?? '';
if (!dbUrl.includes('_perf')) {
  throw new Error(
    `Refusing to run seed-large: DATABASE_URL must target a *_perf database (got "${dbUrl}").`,
  );
}

async function seedLarge(): Promise<void> {
  let client: PoolClient | undefined;
  const startedAt = Date.now();

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    console.log('1/6 Inserting 5,000 users...');
    await client.query(`
      INSERT INTO users (email, password_hash)
      SELECT
        'perf-user-' || g || '@example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$perf_benchmark_placeholder_hash'
      FROM generate_series(1, 5000) AS g;
    `);

    console.log('2/6 Inserting 20 events...');
    await client.query(`
      INSERT INTO events (name, venue, starts_at, sale_opens_at, total_seats)
      SELECT
        'LastSeat Perf Event #' || g,
        'Arena Hall ' || ((g % 4) + 1),
        now() + (g || ' days')::interval,
        now() - interval '1 day',
        25000
      FROM generate_series(1, 20) AS g;
    `);

    console.log('3/6 Inserting 500,000 seats (25,000 per event)...');
    await client.query(`
      INSERT INTO seats (event_id, label, status)
      SELECT
        e.id,
        'S-' || n,
        'available'
      FROM events e
      CROSS JOIN generate_series(1, 25000) AS n
      ORDER BY e.id, n;
    `);

    console.log('4/6 Inserting ~300,000 confirmed bookings...');
    await client.query(`
      INSERT INTO bookings (user_id, event_id, seat_id, status, created_at)
      SELECT
        1 + (s.id % 5000),
        s.event_id,
        s.id,
        'confirmed',
        now() - random() * interval '90 days'
      FROM seats s
      WHERE s.id % 5 < 3;
    `);

    console.log('5/6 Inserting ~700,000 cancelled bookings...');
    await client.query(`
      INSERT INTO bookings (user_id, event_id, seat_id, status, created_at)
      SELECT
        1 + floor(random() * 5000)::int,
        s.event_id,
        s.id,
        'cancelled',
        now() - random() * interval '90 days'
      FROM seats s
      CROSS JOIN generate_series(1, 2) AS g
      WHERE random() < 0.7;
    `);

    console.log('6/6 Marking confirmed seats as booked...');
    await client.query(`
      UPDATE seats
      SET status = 'booked'
      WHERE id IN (
        SELECT seat_id
        FROM bookings
        WHERE status = 'confirmed'
      );
    `);

    await client.query('COMMIT');

    console.log('Running ANALYZE for fresh planner statistics...');
    await client.query('ANALYZE');

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`Done in ${elapsedSec}s.`);
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    client?.release();
    await pool.end();
  }
}

seedLarge().catch((err) => {
  console.error('seed-large failed:', err);
  process.exit(1);
});

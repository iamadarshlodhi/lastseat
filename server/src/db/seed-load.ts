import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { pool } from './pool.js';

const USERS = Number(process.env.LOAD_USERS) || 1000;
const SEATS = Number(process.env.LOAD_SEATS) || 100;
const OUT_FILE = path.resolve(__dirname, '../../../load/k6/users.json');

async function main() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not set');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. A fresh event with exactly SEATS seats.
    const event = await client.query<{ id: string }>(
      `INSERT INTO events (name, venue, starts_at, sale_opens_at, total_seats)
       VALUES ('Load Test Event', 'Test Hall', now() + interval '30 days',
               now() - interval '1 hour', $1)
       RETURNING id`,
      [SEATS],
    );
    const eventId = Number(event.rows[0].id);

    await client.query(
      `INSERT INTO seats (event_id, label)
       SELECT $1::bigint, 'T' || n FROM generate_series(1, $2::int) AS n ORDER BY n`,
      [eventId, SEATS],
    );

    const seats = await client.query<{ id: string }>(
      'SELECT id FROM seats WHERE event_id = $1 ORDER BY id',
      [eventId],
    );

    // 2. USERS users, inserted in one statement with a placeholder hash
    // (their logins are never used, only their signed cookies below).
    const stamp = Date.now();
    const users = await client.query<{ id: string; email: string }>(
      `INSERT INTO users (email, password_hash)
       SELECT 'load-' || $1::text || '-' || n || '@test.local', 'not-a-real-hash'
       FROM generate_series(1, $2::int) AS n
       RETURNING id, email`,
      [String(stamp), USERS],
    );

    await client.query('COMMIT');

    // 3. A signed login cookie for each user, saved for k6 to read.
    const cookies = users.rows.map((u) => ({
      id: u.id,
      cookie: `token=${jwt.sign({ id: u.id, email: u.email }, secret, { expiresIn: '1d' })}`,
    }));

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(
      OUT_FILE,
      JSON.stringify({ eventId, seatIds: seats.rows.map((s) => Number(s.id)), users: cookies }),
    );

    console.log(
      `event ${eventId}: ${SEATS} seats, ${USERS} users, written to ${path.relative(process.cwd(), OUT_FILE)}`,
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
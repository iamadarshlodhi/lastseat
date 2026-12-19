import jwt from 'jsonwebtoken';
import { pool } from '../src/db/pool';
import { redis } from '../src/redis/client';

// Wipes everything and creates one event with `seatCount` seats (ids 1..n).
export async function resetDatabase(seatCount = 500): Promise<{ eventId: number }> {
  await pool.query(
    'TRUNCATE bookings, seats, events, users, outbox RESTART IDENTITY CASCADE',
  );
  await redis.flushdb();
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO events (name, venue, starts_at, sale_opens_at, total_seats)
     VALUES ('Test Event', 'Test Hall', now() + interval '30 days',
             now() - interval '1 hour', $1)
     RETURNING id`,
    [seatCount],
  );
  const eventId = Number(rows[0].id); // pg returns BIGINT as a string

  await pool.query(
    `INSERT INTO seats (event_id, label)
     SELECT $1::bigint, 'S' || n
     FROM generate_series(1, $2::int) AS n
     ORDER BY n`,
    [eventId, seatCount],
  );

  return { eventId };
}

// Inserts users directly (no argon2) and returns a login cookie for each.
export async function createUserCookies(count: number): Promise<string[]> {
  const { rows } = await pool.query<{ id: string; email: string }>(
    `INSERT INTO users (email, password_hash)
     SELECT 'user' || n || '@test.local', 'not-a-real-hash'
     FROM generate_series(1, $1::int) AS n
     RETURNING id, email`,
    [count],
  );

  return rows.map((u) => {
    const token = jwt.sign(
      { id: u.id, email: u.email },
      process.env.JWT_SECRET!,
      { expiresIn: '1h' },
    );
    return `token=${token}`;
  });
}
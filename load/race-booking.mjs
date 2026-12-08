import crypto from 'node:crypto';
import path from 'node:path';

try {
  process.loadEnvFile(path.resolve(import.meta.dirname, '../server/.env'));
} catch {
  // Ignore if variables are already provided by the environment
}

const PORT = process.env.PORT;
if (!PORT) {
  throw new Error('PORT is not set in server/.env');
}

const BASE_URL = `http://localhost:${PORT}`;
const CONCURRENCY = 50;
const EVENT_ID = 1;
const SEAT_ID = 1;
// Optional route suffix, e.g. node race-booking.mjs /conditional
const ENDPOINT = process.argv[2] ?? '';

// Abort early if the seat is already taken, so a stale database can't make
// the test pass with zero successful bookings.
async function assertSeatAvailable() {
  const res = await fetch(`${BASE_URL}/api/events/${EVENT_ID}/seats`);
  if (!res.ok) {
    throw new Error(`Could not load seats for event ${EVENT_ID}: ${res.status}`);
  }
  const { seats } = await res.json();
  const seat = seats.find((s) => String(s.id) === String(SEAT_ID));
  if (!seat || seat.status !== 'available') {
    throw new Error(
      `Seat ${SEAT_ID} is not available. Run: npm run seed -- --reset`,
    );
  }
}

async function createTestUser(runId, index) {
  const email = `race-${runId}-${index}@test.local`;
  const password = crypto.randomBytes(16).toString('hex');

  const res = await fetch(`${BASE_URL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });

  if (!res.ok) {
    throw new Error(`Signup failed for user ${index}: ${res.status}`);
  }

  const rawCookie = res.headers.get('set-cookie');
  if (!rawCookie) {
    throw new Error('No set-cookie header returned');
  }

  const { user } = await res.json();
  return {
    userId: user.id,
    cookie: rawCookie.split(';')[0],
  };
}

async function run() {
  await assertSeatAvailable();

  const runId = crypto.randomUUID().slice(0, 8);
  console.log(`Creating ${CONCURRENCY} ephemeral test users on ${BASE_URL}...`);

  // Create users in batches of 10 so argon2 hashing doesn't spike CPU right before the race
  const users = [];
  for (let i = 0; i < CONCURRENCY; i += 10) {
    const batch = Array.from({ length: Math.min(10, CONCURRENCY - i) }, (_, j) =>
      createTestUser(runId, i + j + 1),
    );
    users.push(...(await Promise.all(batch)));
  }

  console.log(
    `Firing ${CONCURRENCY} parallel requests from ${users.length} distinct users for event ${EVENT_ID}, seat ${SEAT_ID}...\n`,
  );

  const requests = users.map((u) =>
    fetch(`${BASE_URL}/api/bookings${ENDPOINT}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: u.cookie,
      },
      body: JSON.stringify({ eventId: EVENT_ID, seatId: SEAT_ID }),
    }).then(async (res) => ({
      userId: u.userId,
      status: res.status,
      body: await res.json(),
    })),
  );

  const results = await Promise.all(requests);

  const counts = {};
  for (const r of results) {
    counts[r.status] = (counts[r.status] || 0) + 1;
  }

  // Which mechanism rejected the losers: the lock ("Seat is already booked")
  // or the unique index ("Resource already exists")?
  const byMessage = {};
  for (const r of results) {
    const key = `${r.status} ${r.body.error ?? 'created'}`;
    byMessage[key] = (byMessage[key] || 0) + 1;
  }

  console.log('Status code summary:', counts);
  console.log('By response:', byMessage);
  const created = results.filter((r) => r.status === 201);
  console.log(`Total 201 Created responses: ${created.length}`);
  if (created.length > 0) {
    console.log(
      'Created bookings:',
      created.map((r) => r.body.booking),
    );
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
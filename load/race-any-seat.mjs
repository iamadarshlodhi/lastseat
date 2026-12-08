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

async function countAvailableSeats() {
  const res = await fetch(`${BASE_URL}/api/events/${EVENT_ID}/seats`);
  if (!res.ok) {
    throw new Error(`Could not load seats for event ${EVENT_ID}: ${res.status}`);
  }
  const { seats } = await res.json();
  return seats.filter((s) => s.status === 'available').length;
}

async function createTestUser(runId, index) {
  const email = `any-${runId}-${index}@test.local`;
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
  return { userId: user.id, cookie: rawCookie.split(';')[0] };
}

async function run() {
  const available = await countAvailableSeats();
  const expected = Math.min(CONCURRENCY, available);
  console.log(
    `${available} seats available. Expecting ${expected} x 201 and ${CONCURRENCY - expected} x 409.`,
  );

  const runId = crypto.randomUUID().slice(0, 8);
  console.log(`Creating ${CONCURRENCY} ephemeral test users on ${BASE_URL}...`);

  const users = [];
  for (let i = 0; i < CONCURRENCY; i += 10) {
    const batch = Array.from({ length: Math.min(10, CONCURRENCY - i) }, (_, j) =>
      createTestUser(runId, i + j + 1),
    );
    users.push(...(await Promise.all(batch)));
  }

  console.log(`Firing ${CONCURRENCY} parallel "book any seat" requests...\n`);

  const requests = users.map((u) =>
    fetch(`${BASE_URL}/api/bookings/any`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: u.cookie },
      body: JSON.stringify({ eventId: EVENT_ID }),
    }).then(async (res) => ({
      userId: u.userId,
      status: res.status,
      body: await res.json(),
    })),
  );

  const results = await Promise.all(requests);

  const byMessage = {};
  for (const r of results) {
    const key = `${r.status} ${r.body.error ?? 'created'}`;
    byMessage[key] = (byMessage[key] || 0) + 1;
  }

  const created = results.filter((r) => r.status === 201);
  const labels = new Set(created.map((r) => r.body.seat.label));

  console.log('By response:', byMessage);
  console.log(`Total 201 Created responses: ${created.length}`);
  console.log(`Distinct seats booked: ${labels.size}`);
  console.log(
    created.length === expected && labels.size === created.length
      ? 'PASS'
      : 'FAIL: unexpected count or duplicate seats',
  );
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
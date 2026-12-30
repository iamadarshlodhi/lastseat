# LastSeat

![CI](https://github.com/iamadarshlodhi/lastseat/actions/workflows/ci.yml/badge.svg)

A flash-sale seat booking system built to answer one question: **what happens when thousands of
people try to buy the same seat at the same moment?** A seat is never sold twice. A load test with
1,000 simulated users competing for 100 seats produced exactly 100 bookings and 0 double-bookings.

Live demo: https://172-198-137-4.sslip.io (the demo VM is paused to save credit, so it may be offline)

## What it does

- Browse events, pick up to 4 seats on a seat map, hold them for 10 minutes with a live countdown,
  then confirm the booking, or release the hold.
- My bookings with cancellation, which frees the seat.
- Confirmation emails sent in the background, with retries.

## How it works

Three layers stop double booking: an atomic Redis hold, a row lock inside a Postgres transaction,
and a unique index as the last line of defence. See [docs/design.md](docs/design.md) for the
architecture diagram, the design decisions and the measured results.

Stack: React, TypeScript, Express, PostgreSQL, Redis, BullMQ, Docker Compose, Nginx, Caddy, k6, Vitest.

## Run it locally

You need Docker Desktop.

```bash
docker compose up -d --build --wait
```

Open http://localhost:8080. Emails appear in the fake inbox at http://localhost:8025. To create
demo data (a fresh database has no events), run the seed once against the dev server folder, or
use the production seed command in [docs/session-10-deployment.md](docs/session-10-deployment.md).

## Tests

```bash
cd server
npm install
npm test
```

Needs the Compose stack running (the tests use a separate `lastseat_test` database and Redis
database 1). More than 120 tests, including concurrency tests with 100 simultaneous users.

## Evidence

Every step was measured and saved in [docs/](docs/): the race that double-books before the fix, the
three booking strategies compared, index timings, cache and Lua-script speedups, the 1,000-user
load test, and failure drills (killing a server, stopping Redis, restarting Postgres under load).

## Limits

Built and load-tested on one PC, so absolute numbers are floors. Live seat updates, a waiting room
and payments are designed but not built. See the limits section of the design doc.
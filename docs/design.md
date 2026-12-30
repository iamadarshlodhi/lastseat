# LastSeat: design

## Problem

A flash sale: thousands of people try to buy the same few seats at the same moment. The
one rule that must never break: **a seat is sold at most once**. Everything else (speed,
nice errors, email) is secondary to that.

## Requirements

- No double bookings, even under heavy concurrency and during failures.
- A user holds seats for 10 minutes while deciding, and the hold expires by itself.
- The system degrades with clear errors, not crashes, when Redis or Postgres goes away.
- Confirmation emails are never lost, never block a booking, and survive restarts.

Capacity target (for sizing, not a promise): 10,000 users arriving within a minute for a few
hundred seats, which is roughly 170 users per second at the front door.

## Architecture

```mermaid
flowchart LR
  U[Browser] -->|HTTPS| C[Caddy]
  C --> N[Nginx and React app]
  N -->|/api| S1[Server 1]
  N -->|/api| S2[Server 2]
  N -->|/api| S3[Server 3]
  S1 & S2 & S3 --> PG[(PostgreSQL)]
  S1 & S2 & S3 --> R[(Redis)]
  W[Worker] --> PG
  W --> R
  W --> M[Mail server]
```

Caddy terminates HTTPS. Nginx serves the React build and spreads `/api` across three
identical stateless Node servers (logins are signed cookies, shared state lives in Redis and
Postgres). A separate worker sends emails.

## Data model

`users`, `events`, `seats` (status available or booked), `bookings` (confirmed or cancelled),
`outbox`. Migrations are numbered SQL files applied by a small runner that records them in
`schema_migrations`.

## Preventing double booking: three layers

1. **Hold (Redis).** `SET NX` with a 10-minute expiry, done in one Lua script for all requested
   seats: the "held by someone else" check, the per-user cap (8 seats) and the writes are
   atomic. It stops most losers cheaply, but it is advisory: Redis can lose data.
2. **Row lock (Postgres).** Booking runs in a transaction that locks the seat row with
   `SELECT ... FOR UPDATE`, then checks and updates it. Two concurrent bookings of one seat
   queue up, and the second one sees it is already booked.
3. **Unique index.** A partial unique index allows at most one confirmed booking per seat. Even
   if the application code had a bug, the database would refuse the second booking.

Tests prove each layer separately: 100 concurrent attempts on one seat give exactly one booking,
with and without the index, and 1,000 simulated users competing for 100 seats gave exactly 100
bookings and 0 seats sold twice.

## Other design decisions

- **Rate limiting:** sliding window in Redis (one Lua script, using Redis time so all servers
  agree), per user or per IP. It fails open: if Redis is down, requests pass.
- **Caching:** event details are cached in Redis with a 30 s expiry, deleted when a booking or
  cancellation changes the seat count, with a lock so an expiry does not send hundreds of requests
  to the database at once.
- **Emails:** a booking writes an `outbox` row in the same transaction. A loop in the worker moves
  rows onto a BullMQ queue (`SKIP LOCKED`, so several workers never double-handle a row), and the
  queue retries failed sends with backoff. Delivery is at-least-once.
- **Proxies:** `TRUST_PROXY` matches the number of proxies in front (2 in production), so the
  rate limiter sees the real client address and a client cannot fake it.

## Failure behaviour (measured under load)

| Failure | What users see | Measured |
|---|---|---|
| A server dies | A few in-flight requests fail, the rest go to the other servers | 0.3 to 0.5% of requests lost |
| Redis stops | Browsing and login work, holds and bookings return a clean 503 | recovered in 31 ms after restart, no restart of servers |
| Postgres restarts | Clean 503 with Retry-After, servers stay up | 0 raw 500 errors (before the fix: all three servers crashed) |

## Measured results (one PC, CPU saturated, so these are floors)

| Change | Before | After |
|---|---|---|
| Event detail with a cache (25,000-seat event) | 1,116 req/s, p95 25 ms | 8,818 req/s, p95 6 ms |
| Hold as one Lua script instead of 5 Redis calls | 510 req/s, p50 295 ms | 621 req/s, p50 232 ms |

One server versus three on a single machine gave no reliable throughput gain (the same CPU is
shared), though median latency was lower with three. The value of three servers here is
availability, not speed.

## Known limits and what I would do next

- A booking in flight when a server dies can be saved while the user sees an error. Idempotency
  keys would let the client retry safely.
- The hold route reads seat status from Postgres before the Redis step, so a late request can win
  a hold on a seat that was just sold. The booking transaction rejects it, so it only wastes a hold.
- The outbox table is never cleaned up.
- Not built yet: a live seat map, a waiting room, and payments.
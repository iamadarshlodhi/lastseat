# Session 8: load test

Setup: everything on one Windows PC (Docker Desktop): k6, Nginx, 3 server containers,
Postgres 18, Redis 7. The PC's CPU was at 100% during the tests, so the absolute
numbers are a floor, not a measure of the design's limit.

## 1. Contention: 1,000 users, 100 seats

Each user arrives within 2 seconds, picks random seats, holds one (up to 3 tries) and books it.

Result after the database check:

| Check | Result |
|---|---|
| Confirmed bookings | 100 |
| Distinct seats booked | 100 |
| Seats marked booked | 100 |
| Seats sold twice | 0 |
| Unexpected responses | 0 |
| Failed requests | 0% of 2,908 |

About 900 users did not get a seat, which is the point of a sale with 10 buyers per seat.
`holds_won` (101) was slightly above `bookings_made` (100): a late request can win a hold
on a seat that was sold a moment earlier, and the booking transaction rejects it with
a 409. The hold is advisory, the database transaction and unique index decide.

## 2. Finding a bottleneck

Hold storm: 200 users repeatedly holding for 20 s. Measured with Redis command stats
and container CPU, not guessed.

Finding: the PC was at 100% CPU, Postgres was idle (19 idle connections, 1 active),
and one hold request made about 5.4 separate Redis calls (cap check, SET, GET, PTTL, and
a MULTI with ZADD and PEXPIRE).

Change: those calls became one Lua script (`EVAL`): the held-by-someone-else check,
the cap check and the writes run atomically in one round trip.

| Measure | Before | After |
|---|---|---|
| Requests per second | 510 | 621 |
| Latency p50 | 295 ms | 232 ms |
| Latency p95 | 768 ms | 711 ms |
| Redis round trips per hold | about 5.4 | 1 |

Side effects: a multi-seat hold is now all-or-nothing under concurrency (two users
asking for the same pair in opposite order: exactly one gets both) and the per-user
cap is exact (20 simultaneous requests hold exactly 8 seats). Both were known
limitations of the old version, now covered by tests.

## Limits

- One machine, saturated CPU: compare runs only with each other.
- Single runs for the final numbers, not averages of several.
- The hold route still reads seat status from Postgres before the Redis step (see above).

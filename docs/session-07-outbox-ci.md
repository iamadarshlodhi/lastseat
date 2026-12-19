# Session 7: transactional outbox and CI

## The problem

Before this session the server committed a booking and then added the email job to the
queue as a second step. A crash between the two left a booking with no confirmation email,
and nothing recorded that an email was owed.

## The outbox

- The booking route writes a row to the `outbox` table in the same transaction as the
  booking, so both are saved or neither is (tested by breaking the outbox table mid-request:
  the booking rolled back and the seat stayed available).
- A relay loop in the worker reads unprocessed rows with FOR UPDATE SKIP LOCKED, adds one
  queue job per row, and marks the row processed. Four relays running at once handled 30
  rows exactly once each (tested).
- If the queue is unreachable, rows stay in the outbox and are delivered on a later pass
  (tested).

## Manual check (real containers)

1. `docker compose stop worker`
2. Confirmed a booking in the browser. The outbox had one unprocessed row,
   `booking-confirmed` with `{"bookingId": "19"}`, and Mailpit had 0 messages.
3. `docker compose start worker`. The log showed `email job booking-confirmed-19 done`,
   the row showed processed, and Mailpit had exactly 1 message.

## CI (GitHub Actions)

Two parallel jobs on every push to master and every pull request:
- server: Postgres 18, Redis 7 and Mailpit as service containers; type check, migrations
  on the test database, then the full test suite.
- client: install, lint and production build.
Both jobs passed on the first run. GitHub showed a warning that the v4 checkout and
setup-node actions target the deprecated Node 20; they still run (forced onto Node 24),
and updating them to v7 is a later cleanup.

## Limits

- The outbox only grows: processed rows are never deleted. A cleanup job is needed
  before this runs for long.
- Delivery stays at-least-once. If the relay adds a job and crashes before marking the row,
  the row is relayed again; the job id makes the repeat a no-op while the first job still
  exists in Redis, otherwise a second email is possible.
- The relay polls once per second, so an email can be up to about a second late.

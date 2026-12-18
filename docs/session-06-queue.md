# Session 6: confirmation emails through a queue

Setup: BullMQ on Redis (append-only persistence, named volume), a separate worker
container, Mailpit as a fake SMTP inbox, nodemailer for sending.

## What was built

- After a booking commits, the server adds one job (`booking-confirmed-<id>`, 5 attempts,
  exponential backoff). The job id makes adding the same booking twice a no-op.
- The worker loads the booking again, skips cancelled or deleted bookings, and sends the email.
- Redis now persists data (`appendonly yes`), because queued jobs must survive a restart.

## Bug found by a test

The first version of the producer hung when Redis was unreachable. BullMQ waits for its
connection and retries forever, so a command timeout never fires, and a booking request
waited until the test timed out (57 s). Fix: a hard 2 s limit on every enqueue.
A booking now succeeds whether the queue hangs or fails (tested both cases).

## Tests (8, all passing)

One job per booking; duplicate adds create no second job; a booking succeeds when the
queue hangs or throws; the email has the right recipient and subject; no email for a
cancelled or missing booking; a failing job retries and succeeds on attempt 3; a job
that always fails stops after its last attempt.

## Manual crash test

1. `docker compose stop worker`
2. Book a seat in the browser: the page returns at once. `LLEN bull:emails:wait` = 1, Mailpit has 0 messages.
3. `docker compose start worker`: the log shows `email job booking-confirmed-18 done`,
   and Mailpit has exactly 1 message.

## Limits

- Delivery is at-least-once: if the worker dies after sending but before reporting success,
  the job runs again and the email may be sent twice. The job id only prevents duplicate
  jobs, not duplicate sends.
- If the server crashes after the booking commits but before adding the job, that email is
  lost. Session 7 (the outbox) closes this gap.
- The worker retries Redis connections quietly; a health check comes in Session 22.

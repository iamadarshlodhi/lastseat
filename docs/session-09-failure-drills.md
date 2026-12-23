# Session 9: failure drills and instance comparison

Setup: one Windows PC running k6, Nginx, up to 3 server containers, the worker, Postgres 18
and Redis 7. The CPU was saturated during the tests, so absolute numbers are a floor and
only comparisons between runs of the same test mean anything.

## Drill A: killing a server under load

200 users sending holds for 40 s, `docker kill` on one of the three servers mid-run.

| Run | Requests | Failed | Rate |
|---|---|---|---|
| 1 | 20,285 | 56 | 0.27% |
| 2 | 19,216 | 99 | 0.51% |

Nginx log of run 2: 99 responses of 502, 99 upstream resets, 0 timeouts. Each failure is a
request that was already inside the killed server. Nginx never retries a POST that reached a
server, because it cannot know whether the server finished it. Everything else was routed to
the two surviving servers (p95 about 0.7 s). The replacement container was healthy within
about 13 s.

Known gap: a booking in flight on the dying server may be saved, while the user sees an error.
Retrying then reports an expired hold. Idempotency keys (Session 14) close this.

## Drill B: stopping Redis under load

12 s outage during a 40 s run. 14,422 requests, 3,613 failed (25%), every failure was a clean
503 "Holds temporarily unavailable" (Nginx: 3,613 x 503, 0 x 500, 0 x 502). The slowest request took
2.0 s (the Redis client gives up after about 1 s). Holds worked again 31 ms after Redis returned,
with no server restart.

What a user can still do with Redis down:

| Action | Result |
|---|---|
| Event list, event details, seat map | Works, about 1 s slower (held seats show as free) |
| Log in, sign up, view bookings | Works (the rate limiter fails open) |
| Hold or book a seat, view holds | Clean 503 within about 1 s |

## Drill C: restarting Postgres under load

| Version | Servers after restart | Errors shown to users |
|---|---|---|
| Original (no pool error listener) | all 3 crashed | site down until restarted |
| Listener only | stayed up | 134 to 217 raw 500s per run |
| Listener and error mapping | stayed up | 0 raw 500s, 488 clean 503s of 16,701 |

Fixes: a listener on the pool's 'error' event (the pool removes the dead connection itself),
timeouts on connecting and on statements, and an error handler that returns
503 "Database temporarily unavailable" with Retry-After for database shutdown codes, dropped
connections and connection resets that clearly come from the pg library.

## One server versus three

Four alternating runs of the same 30 s hold storm (200 users):

| Servers | Req/s | p50 | p95 | Max |
|---|---|---|---|---|
| 1 | 380 (448, 313) | 480 ms | 685 ms | 892 ms |
| 3 | 348 (379, 317) | 188 ms | 884 ms | 2,945 ms |

On one machine with a saturated CPU, three servers gave no reliable throughput gain (the runs
differ from each other by more than the averages differ). Median latency was lower with three
servers in both pairs, tail latency was higher in both pairs. The measured value of several
instances here is availability, not speed.

## Limits

- One machine, one load generator on the same CPU, short runs, two runs per setting.
- A connection reset during a COMMIT leaves the caller unable to know whether the booking was
  saved. The hold is released either way, so a retry sees "Hold expired or missing".
- The Redis client keeps retrying quietly after an outage: a health check comes in Session 22.

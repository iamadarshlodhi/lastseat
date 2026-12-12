# Day 14: caching, before and after

## Before caching (GET /api/events/1)

Setup: lastseat_perf database (20 events, 25,000 seats per event, about 1M bookings),
no cache, autocannon -c 20 -d 10, local machine.

| Measure | Before |
|---|---|
| Latency p50 | 17 ms |
| Latency p99 | 25 ms |
| Latency max | 125 ms |
| Throughput (avg) | 1,116 req/s |
| Total requests | about 11,000 in 10 s |

## After caching (GET /api/events/1)

Same setup (lastseat_perf, autocannon -c 20 -d 10, local machine). The cache was
empty at the start (cache:event:1 deleted), so the first request was a miss.

| Measure | Before | After | Change |
|---|---|---|---|
| Latency p50 | 17 ms | 1 ms | 17x lower |
| Latency p99 | 25 ms | 6 ms | about 4x lower |
| Latency max | 125 ms | 169 ms | slightly worse |
| Throughput (avg) | 1,116 req/s | 8,818 req/s | about 7.9x |
| Total requests in 10 s | about 11,000 | about 88,000 | 8x |

Notes:
- Max latency is probably the first request, which missed the cache and ran the
  seat-counting query, took the stampede lock and wrote the result.
- A cache hit still costs one Redis round trip (about 1 ms), so the endpoint is
  limited by Redis and Node now, not by the database.
- Invalidation: a booking deletes the cached count, verified by hand (10000 -> 9999
  straight away) and by tests.

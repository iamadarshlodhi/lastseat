# Session 5: three server instances behind Nginx

Setup: Docker Compose on one Windows machine (Docker Desktop), 3 server replicas,
Nginx inside the client container, Postgres 18, Redis 7.

## 1. Requests spread across instances

30 requests to GET /api/health through Nginx (port 8080) were answered by all three
containers: 11, 7 and 12 requests. The ids in X-Instance-Id matched `docker ps`.

## 2. The login limit is shared

12 wrong-password logins through Nginx: attempts 1 to 10 returned 401, attempts
11 and 12 returned 429, and different instances answered them. There was one Redis key,
`rl:login:ip:172.19.0.1`: the Docker gateway address, taken from X-Forwarded-For
because TRUST_PROXY=1.

## 3. Killing an instance under load

Test 1, before the fix: 90 sequential requests, `docker kill lastseat-server-2`
mid-run. 89 succeeded and 1 hung for 20 s until my script gave up. Nginx waited on
the dead address (default connect timeout is 60 s).

Fix in nginx.conf: `proxy_connect_timeout 2s`, `proxy_next_upstream_tries 3`,
`proxy_next_upstream_timeout 10s`, resolver `valid=5s`.

Test 2, after the fix: autocannon, 20 connections, 30 s, `docker kill` during the run.

| Measure | Result |
|---|---|
| Successful responses (2xx) | 59,244 |
| 5xx responses | 0 |
| Timeouts | 0 |
| Connection errors | 9 (about 0.015%) |
| Latency p50 | 15 ms |
| Latency p99 | 43 ms |
| Latency max | 4,017 ms |

Nginx log: all errors fell within the same second and named the killed upstream
(172.19.0.4): connection reset and premature close (requests in flight when the
container died) and connection refused (new attempts). Nginx retried these GET requests
on live servers, which is why no 5xx reached the client. The 4 s maximum matches two
2 s connect timeouts before a live server answered.

## Limits

- Only GET /api/health was tested.
- Nginx never retries a POST that already reached a server, so a booking in flight at
  a crash returns an error instead of risking a double booking. Idempotency keys
  (Session 14) let clients retry safely.
- `docker kill` is a hard crash. Graceful shutdown (Session 22) should make planned
  restarts error-free.

# Session 10: deployment

## Where it runs

- One Azure VM (Standard_B2ls_v2: 2 vCPU, 4 GiB RAM), Ubuntu 24.04, India South Central,
  static public IP, 30 GB standard SSD, key-only SSH.
- The same services as local, defined in `docker-compose.prod.yml`: 3 server replicas, worker,
  Postgres 18, Redis 7 (append-only file), Nginx with the React build, Mailpit (fake inbox).
- HTTPS by Caddy: automatic certificate, host name `172-198-137-4.sslip.io` (a public DNS
  service that resolves the name to the IP).
- Only Caddy publishes ports (80 and 443). Postgres and Redis are not reachable from outside.
  Mailpit listens on 127.0.0.1:8025 only (view it through an SSH tunnel).

## Secrets

`.env.prod` exists only on the server (permissions 600, values from `openssl rand`) and is
never committed. In production the server refuses to start if `JWT_SECRET` is missing, shorter
than 32 characters or one of the development defaults, or if `COOKIE_SECURE` is not `true`.

## First-time setup (on the VM)

    git clone https://github.com/iamadarshlodhi/lastseat.git && cd lastseat
    # create .env.prod from .env.prod.example with random secrets
    echo 'export COMPOSE_FILE=docker-compose.prod.yml COMPOSE_ENV_FILES=.env.prod' >> ~/.bashrc
    source ~/.bashrc
    docker compose up -d --build --wait
    docker compose run --rm --no-deps migrate node dist/db/seed.js   # demo event, once, never --reset

## Updating

    cd ~/lastseat && git pull && docker compose up -d --build --wait

Migrations run automatically (the one-shot `migrate` service) before the servers start.

## Checks run against the live site

| Check | Result |
|---|---|
| Page over HTTPS | 200 with the CSP and nosniff headers |
| /api/health | {"status":"ok","db":"up"} |
| Plain HTTP | 308 redirect to HTTPS |
| Open ports from the internet | 22, 80, 443 only (5432, 6379, 8025 closed) |
| Rate limiter behind Caddy and Nginx | counts the real client address (TRUST_PROXY=2) |
| Full booking over HTTPS | 3 bookings, 3 confirmation emails sent by the worker |

## Limits

- One VM is one point of failure: if it stops, the site stops.
- SSH (port 22) is open to the internet. Login is key-only, but restricting it or adding
  fail2ban would be the next step.
- No automated Postgres backups yet (only `pg_dump` by hand).
- Emails go to the internal fake inbox, not to real addresses. A real SMTP provider is a
  matter of four environment variables (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`).
- The sslip.io name depends on a third-party service. A real domain would be better.
- The VM runs on student credit that expires on 25 Dec 2027. Stop (deallocate) the VM when it
  is not needed, and delete the resource group when the project ends.

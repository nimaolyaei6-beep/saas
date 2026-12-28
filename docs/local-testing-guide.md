# Local Testing & Verification Guide (Windows PowerShell + Docker)

This guide covers running **Event SaaS Backend** (`identity-service`, `event-management-service`, `ticketing-service`) and every test tier locally on Windows using **PowerShell**.

> **Important:** This repository uses **npm** exclusively (`package-lock.json` + npm workspaces). Do not migrate to Bun or pnpm.

---

## 1. Prerequisites

- **Node.js** `>= 22.0.0` and **npm** `>= 10.0.0`
- **Docker Desktop for Windows** (WSL2 backend) for PostgreSQL (`5432`, `5433`, `5434`) and RabbitMQ (`5672`, management UI `15672`)
- **PowerShell 5.1+ or 7+**

---

## 2. Environment Setup & Loading `.env` into PowerShell

```powershell
npm ci
Copy-Item .env.example .env
```

Generate strong secrets (`>= 32` chars) for `JWT_SECRET` and `INTERNAL_SERVICE_KEY`:

```powershell
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('INTERNAL_SERVICE_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

Load `.env` variables into the current PowerShell session (PowerShell does not auto-export `.env` files):

```powershell
Get-Content .env | ForEach-Object {
  $line = $_.Trim()
  if (-not $line -or $line.StartsWith('#')) { return }
  $parts = $line.Split('=', 2)
  if ($parts.Length -eq 2) {
    [System.Environment]::SetEnvironmentVariable($parts[0].Trim(), $parts[1].Trim(), 'Process')
  }
}
```

Mandatory variables for `apps/identity-service/prisma/seed.ts` (fails loudly if missing or invalid):
- `PLATFORM_ADMIN_NAME`, `PLATFORM_ADMIN_PHONE`, `PLATFORM_ADMIN_PASSWORD` (`>= 12` chars; never logged)
- `SEED_PLAN_BASIC_PRICE`, `SEED_PLAN_BASIC_MAX_ACTIVE_EVENTS`, `SEED_PLAN_BASIC_MAX_CAMPAIGNS_PER_MONTH`
- Optional plans (`SEED_PLAN_PRO_*`, `SEED_PLAN_ENTERPRISE_*`): skipped only when all 3 vars are unset; partial configuration throws.
- Database connection: accepts either `IDENTITY_DATABASE_URL` (host) or `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` (Docker, URL-encoded automatically).

`SWAGGER_ENABLED` defaults to `false` in `docker-compose.yml` and when `NODE_ENV=production`. Set `SWAGGER_ENABLED=true` explicitly only for local inspection.

---

## 3. Infrastructure Startup

Start PostgreSQL databases and RabbitMQ only:

```powershell
docker compose up -d identity-postgres event-postgres ticketing-postgres rabbitmq
docker compose ps
```

Or run the entire stack in Docker:

```powershell
docker compose up -d --build
```

Verify health endpoints:

```powershell
curl.exe http://localhost:3001/health
curl.exe http://localhost:3002/health
curl.exe http://localhost:3003/health
```

---

## 4. Database Migrations & Seed (Development DBs)

```powershell
# Identity Service (5 business tables)
npm run prisma:validate
npm run prisma:generate
npm run prisma:migrate:deploy
npm run db:seed

# Event Management Service (5 business tables)
npm run prisma:validate:event
npm run prisma:generate:event
npm run prisma:migrate:deploy:event

# Ticketing Service (4 business tables; no Outbox table)
npm run prisma:validate:ticketing
npm run prisma:generate:ticketing
npm run prisma:migrate:deploy:ticketing
```

Note: Inside Docker (`identity-service`), run seed with:

```powershell
docker compose exec identity-service npx tsx prisma/seed.ts
```

Start each service locally (root `dev` intentionally starts Identity only):

```powershell
# Terminal 1 — Identity Service (port 3001)
npm run dev

# Terminal 2 — Event Management Service (port 3002)
npm run dev:event

# Terminal 3 — Ticketing Service (port 3003)
npm run dev:ticketing
```

---

## 5. Test Tier Classification

| Tier | Command | Infrastructure Required | What It Verifies |
|---|---|---|---|
| **Tier A — Unit Tests (no DB/broker)** | `npm run test:all` | None | Env validation, auth guards, DTO bounds, sagas & claim-token fencing, `OrderPaidPublisherService` heartbeat/ACK/`basic.return`/timeout, `seed.ts` validation, `parseAndValidateCloseResponse`. |
| **Tier A — Cross-Service Safety Unit Tests** | `node --test test/cross-service/cross-service-safety.test.mjs` | None | Fail-closed refusal on missing config, non-`_test` DBs, mixed configs, missing/mismatched `/health` `databaseName`. |
| **Tier B — DB Integration / E2E (stubbed peer HTTP)** | `npm run test:e2e`, `npm run test:integration:event`, `npm run test:integration:ticketing` | Isolated `*_test` PostgreSQL DBs | Real PostgreSQL locking, constraints, migrations, partial indexes, and concurrency with mocked/stubbed peer HTTP clients. |
| **Tier C — Real Cross-Service HTTP & RabbitMQ** | `npm run test:integration:cross-service` | All 3 services started with `NODE_ENV=test` + 3 distinct `*_test` DBs + RabbitMQ | Genuine cross-service HTTP requests, DB identity verification (`SELECT current_database()` + `/health` `databaseName`), 413 body limits, closed-tombstone rejection, concurrent seat reservation, optional E2E flow, and RabbitMQ binding inspection. |

---

## 6. Tier A — Build, Typecheck & Unit Tests

```powershell
npm run build:all
npm run typecheck:all
npm run test:all
node --test test/cross-service/cross-service-safety.test.mjs
```

---

## 7. Tier B — Isolated `*_test` PostgreSQL Tests

Create dedicated `*_test` databases once (never target `identity_db`, `event_db`, or `ticketing_db`):

```powershell
docker compose exec identity-postgres psql -U $env:POSTGRES_USER -d postgres -c "CREATE DATABASE identity_db_test;"
docker compose exec event-postgres psql -U $env:EVENT_POSTGRES_USER -d postgres -c "CREATE DATABASE event_db_test;"
docker compose exec ticketing-postgres psql -U $env:TICKETING_POSTGRES_USER -d postgres -c "CREATE DATABASE ticketing_db_test;"
```

### Identity E2E

```powershell
$env:NODE_ENV="test"
$env:IDENTITY_DATABASE_URL="postgresql://identity_app:PASSWORD@localhost:5432/identity_db_test?schema=public"
$env:JWT_SECRET="test-jwt-secret-key-at-least-32-chars-long"
$env:INTERNAL_SERVICE_KEY="test-internal-service-key-at-least-32-chars"
npm run prisma:migrate:deploy
npm run test:e2e
```

### Event Management PostgreSQL Concurrency (stubbed Ticketing client)

```powershell
$env:NODE_ENV="test"
$env:EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public"
npm run prisma:migrate:deploy:event
npm run test:integration:event
```

### Ticketing PostgreSQL Concurrency (mocked Event Management client)

```powershell
$env:NODE_ENV="test"
$env:TICKETING_DATABASE_URL="postgresql://ticketing_app:PASSWORD@localhost:5434/ticketing_db_test?schema=public"
npm run prisma:migrate:deploy:ticketing
npm run test:integration:ticketing
```

---

## 8. Tier C — Genuine Cross-Service HTTP Integration Tests

Start all three services with `NODE_ENV=test` pointing to the three distinct `*_test` databases so `/health` exposes `databaseName` for pre-flight verification (services never expose `databaseName` outside `NODE_ENV=test`).

```powershell
$env:RUN_CROSS_SERVICE_INTEGRATION="true"
$env:NODE_ENV="test"
$env:IDENTITY_SERVICE_URL="http://localhost:3001"
$env:EVENT_MANAGEMENT_SERVICE_URL="http://localhost:3002"
$env:TICKETING_SERVICE_URL="http://localhost:3003"
$env:INTERNAL_SERVICE_KEY="<same key configured on all 3 services>"

# Mandatory explicit test database URLs (never falls back to dev *_DATABASE_URL)
$env:IDENTITY_TEST_DATABASE_URL="postgresql://identity_app:PASSWORD@localhost:5432/identity_db_test?schema=public"
$env:EVENT_TEST_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public"
$env:TICKETING_TEST_DATABASE_URL="postgresql://ticketing_app:PASSWORD@localhost:5434/ticketing_db_test?schema=public"

# Optional: full organizer -> publish -> concurrent reserve -> pay -> idempotent complete
$env:ORGANIZER_BEARER_TOKEN="<active OWNER/MANAGER JWT>"
$env:ORGANIZER_TENANT_ID="<tenant UUID>"
$env:CUSTOMER_BEARER_TOKEN="<active USER JWT>"

# Optional: verify RabbitMQ exchange -> retention queue binding
$env:RABBITMQ_MANAGEMENT_URL="http://localhost:15672"
$env:RABBITMQ_MANAGEMENT_USER="<RABBITMQ_DEFAULT_USER>"
$env:RABBITMQ_MANAGEMENT_PASSWORD="<RABBITMQ_DEFAULT_PASS>"

npm run test:integration:cross-service
```

The harness fails closed before sending any state-changing HTTP request if any database URL is missing, ambiguous, non-`_test`, duplicated, or mismatches `SELECT current_database()` or `/health.databaseName`.

---

## 9. Verify RabbitMQ `OrderPaid` Topology

```powershell
docker compose exec rabbitmq rabbitmqctl list_queues name durable messages
docker compose exec rabbitmq rabbitmqctl list_bindings source_name destination_name routing_key
```

Expected:
- Exchange: `saas.events` (`topic`, `durable: true`)
- Retention queue: `ticketing.order.paid.v1.queue` (`durable: true`)
- Routing key: `ticketing.order.paid.v1`
- `payments.order_paid_published_at` is set only after broker ACK without `basic.return` and matching `order_paid_claim_token`.

---

## 10. Safe Cleanup

Stop containers without destroying volumes:

```powershell
docker compose down
```

Do not run `docker compose down -v` unless you intentionally want to wipe all local PostgreSQL and RabbitMQ data. The cross-service harness prints any immutable/tombstoned `cs_test_*` records remaining in `*_test` databases after targeted cleanup.

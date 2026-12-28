# Local Testing & Verification Guide (Windows PowerShell + Docker)

This guide covers running **Event SaaS Backend** (`identity-service`, `event-management-service`, `ticketing-service`) and every test tier locally on Windows (PowerShell 5.1/7+ or Command Prompt).

> **Important:** The repository uses **npm** exclusively (`package-lock.json` + npm workspaces). Do not migrate to Bun or pnpm.

---

## 1. Prerequisites

- **Node.js** `>= 22.0.0` and **npm** `>= 10.0.0`
- **Docker Desktop for Windows** (with WSL2 backend) for PostgreSQL (`5432`, `5433`, `5434`) and RabbitMQ (`5672`, management UI `15672`)
- **PowerShell** (commands below use PowerShell syntax; cmd equivalents noted where helpful)

---

## 2. Environment Setup

```powershell
npm ci
Copy-Item .env.example .env
```

Generate two independent cryptographically strong secrets (`>= 32` characters) and populate `JWT_SECRET` and `INTERNAL_SERVICE_KEY` in `.env`:

```powershell
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('INTERNAL_SERVICE_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

Notes for Docker Compose (`Issue I`):
- `identity-service` maps `"${IDENTITY_PORT:-3001}:${IDENTITY_PORT:-3001}"`, uses a dynamic Node healthcheck on `process.env.IDENTITY_PORT || 3001`, and constructs `IDENTITY_DATABASE_URL` inside the container via `encodeURIComponent` from `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` (optional override: `IDENTITY_DOCKER_DATABASE_URL`).
- Never commit `.env` to version control.

---

## 3. Infrastructure Startup Order

Start only infrastructure dependencies first when running services locally via npm:

```powershell
docker compose up -d identity-postgres event-postgres ticketing-postgres rabbitmq
docker compose ps
```

Or run the entire stack inside containers:

```powershell
docker compose up -d --build
```

Check health endpoints:

```powershell
curl.exe http://localhost:3001/health
curl.exe http://localhost:3002/health
curl.exe http://localhost:3003/health
```

RabbitMQ Management UI: `http://localhost:15672`

---

## 4. Database Migrations & Seed (Dev Databases)

```powershell
# Identity Service (5 tables)
npm run prisma:validate
npm run prisma:generate
npm run prisma:migrate:deploy
npm run db:seed

# Event Management Service (5 tables)
npm run prisma:validate:event
npm run prisma:generate:event
npm run prisma:migrate:deploy:event

# Ticketing Service (4 tables)
npm run prisma:validate:ticketing
npm run prisma:generate:ticketing
npm run prisma:migrate:deploy:ticketing
```

Start each service in its own terminal (startup order: Identity -> Event Management -> Ticketing):

```powershell
# Terminal 1 — Identity Service (port 3001; root `dev` intentionally runs Identity)
npm run dev

# Terminal 2 — Event Management Service (port 3002)
npm run dev:event

# Terminal 3 — Ticketing Service (port 3003)
npm run dev:ticketing
```

---

## 5. Build, Typecheck & Unit Tests (No DB or Broker Required)

```powershell
npm run build:all
npm run typecheck:all
npm run test:all
```

Unit tests cover all hardened invariants (two-phase sagas, zero HTTP in open transactions, `5,000` seats/session, `200` sessions & `50,000` total seats per batch, `413 PAYLOAD_TOO_LARGE` mapping, `OrderPaid` topology + `mandatory: true` + `basic.return` + NACK/timeout, separated `TenantAccessGuard` subscription policy, idempotent `completeEvent`, `CLOSED_SKIPPED` rejection, and `resolveIdentityDatabaseUrl` URL encoding).

---

## 6. Isolated `*_test` DB Integration Tests (DB Concurrency, Stubbed Peers)

> These tests enforce `*_test` database names and **never** touch `identity_db`, `event_db`, or `ticketing_db`. They test real PostgreSQL locking/constraints/migrations while stubbing/mocking peer HTTP clients.

Create isolated test databases once:

```powershell
docker compose exec identity-postgres psql -U $env:POSTGRES_USER -d postgres -c "CREATE DATABASE identity_db_test;"
docker compose exec event-postgres psql -U $env:EVENT_POSTGRES_USER -d postgres -c "CREATE DATABASE event_db_test;"
docker compose exec ticketing-postgres psql -U $env:TICKETING_POSTGRES_USER -d postgres -c "CREATE DATABASE ticketing_db_test;"
```

### Identity E2E

```powershell
$env:IDENTITY_DATABASE_URL="postgresql://identity_app:PASSWORD@localhost:5432/identity_db_test?schema=public"
$env:JWT_SECRET="test-jwt-secret-key-at-least-32-chars-long"
$env:INTERNAL_SERVICE_KEY="test-internal-service-key-at-least-32-chars"
npm run prisma:migrate:deploy
npm run test:e2e
```

### Event Management PostgreSQL Concurrency Tests (stubbed Ticketing client)

```powershell
$env:EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public"
npm run prisma:migrate:deploy:event
npm run test:integration:event
```

### Ticketing PostgreSQL Concurrency Tests (mocked Event Management client)

```powershell
$env:TICKETING_DATABASE_URL="postgresql://ticketing_app:PASSWORD@localhost:5434/ticketing_db_test?schema=public"
npm run prisma:migrate:deploy:ticketing
npm run test:integration:ticketing
```

---

## 7. Real Cross-Service HTTP Integration Tests

With **Identity (`3001`)**, **Event Management (`3002`)**, **Ticketing (`3003`)**, and **RabbitMQ (`5672`/`15672`)** running:

```powershell
$env:RUN_CROSS_SERVICE_INTEGRATION="true"
$env:IDENTITY_SERVICE_URL="http://localhost:3001"
$env:EVENT_MANAGEMENT_SERVICE_URL="http://localhost:3002"
$env:TICKETING_SERVICE_URL="http://localhost:3003"
$env:INTERNAL_SERVICE_KEY="<same key from .env>"

# Optional: full organizer -> publish -> concurrent order -> pay -> idempotent complete
$env:ORGANIZER_BEARER_TOKEN="<active OWNER/MANAGER JWT>"
$env:ORGANIZER_TENANT_ID="<tenant UUID>"
$env:CUSTOMER_BEARER_TOKEN="<active USER JWT>"

# Optional: verify RabbitMQ exchange -> retention queue binding
$env:RABBITMQ_MANAGEMENT_URL="http://localhost:15672"
$env:RABBITMQ_MANAGEMENT_USER="<RABBITMQ_DEFAULT_USER>"
$env:RABBITMQ_MANAGEMENT_PASSWORD="<RABBITMQ_DEFAULT_PASS>"

npm run test:integration:cross-service
```

---

## 8. Verify RabbitMQ `OrderPaid` Topology & Retention

After paying an order (`POST /api/v1/orders/:orderId/pay` with `x-mock-payment-outcome: SUCCESS` in non-production):

```powershell
# Confirm queue exists, is durable, and receives OrderPaid messages
docker compose exec rabbitmq rabbitmqctl list_queues name durable messages
docker compose exec rabbitmq rabbitmqctl list_bindings source_name destination_name routing_key
```

Expected:
- Exchange: `saas.events` (`topic`, `durable: true`)
- Durable retention queue: `ticketing.order.paid.v1.queue`
- Binding: `saas.events` -> `ticketing.order.paid.v1.queue` with routing key `ticketing.order.paid.v1`
- Payment row in `ticketing_db` has `order_paid_published_at IS NOT NULL` only after broker ACK without `basic.return`.

---

## 9. Common Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Invalid environment configuration` on startup | Missing DB URL, `JWT_SECRET`, or `INTERNAL_SERVICE_KEY` | Copy `.env.example` to `.env` and populate strong values (`>= 32` chars). |
| `413 PAYLOAD_TOO_LARGE` | Request exceeded service limit (`2mb` Event Management, `10mb` Ticketing) | Ensure batch stays within `200` sessions and `50,000` total seats (`5,000` max seats/session). |
| `409 LIFECYCLE_OPERATION_PENDING` | Event or Session has an in-flight `PUBLISH`, `CANCEL`, `COMPLETE`, or `INIT_INVENTORY` saga | Wait for automatic `LifecycleReconciliationService` retry once Ticketing recovers. |
| `409 INVENTORY_SYNC_REJECTED` | Ticketing returned `CLOSED_SKIPPED` for a closed session | Closed sessions have durable tombstones and cannot be reopened. |
| `503` on `/health` | Service cannot reach its local PostgreSQL instance | Check `docker compose ps` and confirm matching host ports (`5432`, `5433`, `5434`). |
| Identity fails to connect with special chars in password | Unencoded characters in manual `IDENTITY_DATABASE_URL` | Use `POSTGRES_*` vars inside Docker or URL-encode password (`encodeURIComponent`). |

---

## 10. Safe Non-Destructive Cleanup

Stop containers while preserving database volumes:

```powershell
docker compose down
```

Remove **only** test data inside `*_test` databases when desired (never run `down -v` unless you intentionally want to wipe all local dev databases).

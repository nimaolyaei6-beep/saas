# Notification Service (`@event-saas/notification-service`)

Independent NestJS microservice responsible for In-App notifications, deterministic local `SMS_MOCK` delivery simulation, delivery-attempt history, and RabbitMQ integration for the Event SaaS platform.

- **Service name:** `notification-service`
- **HTTP Port:** `3005` (`NOTIFICATION_PORT`)
- **Database:** `notification_db` (PostgreSQL 17, host port `5436`, container port `5432`, user `notification_app`)
- **Global API prefix:** `/api/v1` (except `GET /health`)

## Responsibilities

1. Persist customer-visible **In-App** notifications (`IN_APP`).
2. Process deterministic local mock SMS records (**`SMS_MOCK`**) with up to 3 total attempts and zero external SMS providers or phone-number delivery.
3. Record final notification status (`SUCCESS` / `FAILED`) and preserve every delivery attempt in `delivery_attempts`.
4. Consume `OrderPaid` v1 from Ticketing independently (no `CampaignDeliveryResult` published for `OrderPaid`).
5. Consume `CampaignMessageRequested` v1 from Audience (one command per recipient) and publish `CampaignDeliveryResult` v1 back to Audience (`SUCCESS` or `FAILED` only).
6. Expose authenticated customer REST APIs for inbox listing, unread filtering, and idempotent read-state updates.
7. Expose an authenticated organizer REST API for inspecting campaign recipient delivery-attempt history.

## Database Schema (Exactly Two Application Tables)

Owned exclusively via Prisma 7 (`prisma/schema.prisma`, `prisma/migrations/`):

1. **`notifications`** — `id`, `tenant_id` (nullable), `recipient_user_id`, `title` (VARCHAR 255), `message` (TEXT), `channel` (`IN_APP` | `SMS_MOCK`), `status` (`PENDING` | `SUCCESS` | `FAILED`), `created_at`, `read_at` (nullable; check constraint enforces `read_at IS NULL` for `SMS_MOCK`).
2. **`delivery_attempts`** — `id`, `notification_id` (FK to `notifications`, **non-unique**), `status` (`SUCCESS` | `FAILED`), `attempted_at`, `result_message`.

No Inbox, Outbox, Idempotency, EventLog, or third business table exists.

## Idempotency Strategy (UUIDv5)

Uses fixed RFC 4122/9562 UUIDv5 namespace `86000293-8ba7-45b2-b2f6-0090edffd437` via Node's `node:crypto`:

- **OrderPaid Notification ID:** `order-paid:v1:{tenantId}:{orderId}`
- **Campaign Notification ID:** `campaign-notification:v1:{tenantId}:{campaignId}:{recipientUserId}`
- **CampaignDeliveryResult Message ID:** `campaign-delivery-result:v1:{tenantId}:{campaignId}:{recipientUserId}`

Atomic `INSERT ... ON CONFLICT ("id") DO NOTHING RETURNING "id"` guarantees concurrent duplicates never execute mock delivery twice or create duplicate attempts. Conflicting immutable payloads are rejected to DLQ without overwriting stored data.

## RabbitMQ Queues, Bindings & Reliability

Exchange: `saas.events` (`topic`, `durable: true`)  
Notification DLX: `notification.dlx` (`direct`, `durable: true`)

| Queue | Routing Key | Exchange | DLQ |
|---|---|---|---|
| `notification.order.paid.v1.queue` | `ticketing.order.paid.v1` | `saas.events` | `notification.order.paid.v1.dlq` |
| `notification.campaign.message-requested.v1.queue` | `audience.campaign.message-requested.v1` | `saas.events` | `notification.campaign.message-requested.v1.dlq` |

Publishes `CampaignDeliveryResult` v1 to `saas.events` with routing key `notification.campaign.delivery-result.v1` using `ConfirmChannel`, `persistent: true`, `mandatory: true`, and `basic.return` rejection.

- **Consumer retry:** Up to 3 retries via `x-notification-retry-count` using confirmed default-exchange republishing. Exhausted retries are dead-lettered to Notification's DLQ.
- **Invalid/legacy channels:** `EMAIL`, `SMS`, `PUSH` are rejected to Notification's DLQ.
- **Post-commit result publish failure:** Original `CampaignMessageRequested` stays unacknowledged, channel recycles with bounded backoff (5s–60s), and redelivery reconstructs the exact same `CampaignDeliveryResult` (same `messageId` and persisted final `attemptedAt`) without re-running `SMS_MOCK`.
- **Simulated `SMS_MOCK` failure:** Treated as a valid business outcome (`status = FAILED`, published via `CampaignDeliveryResult`), never dead-lettered.

## REST APIs

- `GET /health` — Public `notification_db` readiness probe only.
- `GET /api/v1/notifications` — Authenticated user's `IN_APP` notifications (`page`, `limit`).
- `GET /api/v1/notifications/unread` — Authenticated user's unread `IN_APP` notifications (`status = SUCCESS`, `read_at IS NULL`).
- `PATCH /api/v1/notifications/:notificationId/read` — Marks authenticated user's `IN_APP` notification as read once (preserves original `read_at`; supports UUIDv5; rejects `SMS_MOCK` / other users with safe `404`).
- `GET /api/v1/tenants/:tenantId/campaigns/:campaignId/recipients/:recipientUserId/delivery-attempts` — Requires active tenant `OWNER` or `MANAGER` verified via Identity `POST /api/v1/internal/tenants/:tenantId/context`.

## Environment Variables

- `NODE_ENV`, `NOTIFICATION_PORT` (default `3005`)
- `NOTIFICATION_DATABASE_URL` (or `NOTIFICATION_POSTGRES_HOST`, `NOTIFICATION_POSTGRES_PORT`, `NOTIFICATION_POSTGRES_USER`, `NOTIFICATION_POSTGRES_PASSWORD`, `NOTIFICATION_POSTGRES_DB`)
- `JWT_SECRET`, `INTERNAL_SERVICE_KEY`, `IDENTITY_SERVICE_URL`, `SERVICE_HTTP_TIMEOUT_MS`
- `RABBITMQ_URL` (or `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_DEFAULT_USER`, `RABBITMQ_DEFAULT_PASS`, optional `RABBITMQ_VHOST`)
- `SMS_MOCK_SIMULATION_MODE` (`SUCCESS` | `FAIL_ALWAYS` | `FAIL_FIRST_TWO_THEN_SUCCESS`, default `SUCCESS`)
- `CORS_ORIGINS`, `SWAGGER_ENABLED`
- `NOTIFICATION_RABBITMQ_TEST_URL` (dedicated isolated test vhost/broker for `test:rabbitmq:notification`)

## Commands (from repo root)

```powershell
npm run prisma:validate:notification
npm run prisma:generate:notification
npm run prisma:migrate:deploy:notification
npm run typecheck:notification
npm run build:notification
npm run test:notification
npm run test:integration:notification   # requires NOTIFICATION_DATABASE_URL ending in _test
npm run test:rabbitmq:notification      # requires isolated non-"/" vhost in NOTIFICATION_RABBITMQ_TEST_URL
```

## Docker Usage

```powershell
docker compose build notification-service
docker compose up -d notification-postgres notification-service
```

The container runs `prisma migrate deploy` before starting `node dist/src/main.js` as the non-root `node` user.

## Limitations

- No real SMS provider, Bale integration, email, or push delivery.
- No API Gateway or frontend.
- `SMS_MOCK` never marks `read_at` and never appears in the customer In-App inbox.

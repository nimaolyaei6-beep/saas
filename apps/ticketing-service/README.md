# Ticketing Service (`@event-saas/ticketing-service`)

Independent NestJS microservice owning **`ticketing_db`** in the Event SaaS platform (HTTP port `3003`, Docker PostgreSQL host port `5434`).

## Owned Data (`ticketing_db` — Exact 4 Business Tables)

1. **`session_seats`** — Per-session seat inventory snapshots (`session_id`, `seat_id` unique pair), snapshot `row_label_snapshot` & `seat_number_snapshot`, status strictly `AVAILABLE | RESERVED | SOLD`, reservation reference `reserved_order_id` + `reserved_until`, and durable tombstone flag `sales_closed`.
2. **`orders`** — Customer orders with authoritative event snapshot (`tenant_id`, `user_id`, `session_id`, `event_id`, `event_title`, `event_category`), exact PostgreSQL `BIGINT` `total_amount` (serialized as decimal string), status strictly `PENDING_PAYMENT | PAID | PAYMENT_FAILED | EXPIRED`, and DB-clock `expires_at = created_at + 10 minutes`.
3. **`order_items`** — Line items linking `orders` and `session_seats` (`(order_id, session_seat_id)` unique) with `unit_price BIGINT >= 0`.
4. **`payments`** — Payment attempt history (`order_id` intentionally **non-unique**; retries require a new order), status strictly `PENDING | SUCCESS | FAILED`, `transaction_ref`, `failure_reason`, and transactional outbox columns (`paid_at`, `order_paid_message_id`, `order_paid_published_at`, `order_paid_publish_attempts`, `order_paid_next_publish_at`, `order_paid_last_error`). No 5th outbox or tickets table exists.

No cross-service foreign keys or direct queries to `identity_db` or `event_db` exist.

## API Surface

- **Health (`@Public()`):** `GET /health` — checks local `ticketing_db` connectivity only (200 ok / 503 degraded).
- **Public:** `GET /api/v1/public/sessions/:sessionId/seats` — checks authoritative Event Management context first (`PUBLISHED`/`SCHEDULED`), returns local seat availability (`salesOpen`, no internal reservation IDs).
- **Customer (JWT + live Identity `/auth/me`):**
  - `POST /api/v1/orders` — atomic 10-minute reservation under sorted session advisory lock (`hashtextextended(sessionId, 2)`).
  - `GET /api/v1/orders/:orderId` — owner-scoped order detail.
  - `GET /api/v1/me/orders` — paginated customer order history.
  - `POST /api/v1/orders/:orderId/pay` — executes in-process mock payment (`x-mock-payment-outcome: SUCCESS | FAIL` disabled in `production`). On `SUCCESS`: persists `order_paid_message_id` and `paid_at` before commit, marks Order `PAID`, seats `SOLD`. On `FAIL`: marks Payment `FAILED`, Order `PAYMENT_FAILED`, releases reserved seats to `AVAILABLE`.
- **Tenant (`TenantAccessGuard`):**
  - `GET /api/v1/tenants/:tenantId/orders` — paginated tenant-scoped orders.
  - `GET /api/v1/tenants/:tenantId/sessions/:sessionId/sales-summary` — aggregated `PAID` order totals and seat counts.
- **Internal (`InternalServiceKeyGuard`):**
  - `PUT /api/v1/internal/sessions/inventory` — idempotent seat snapshot sync; never reopens sessions with `sales_closed = true`; returns `409 INVENTORY_HISTORY_CONFLICT` if asked to delete referenced seats.
  - `POST /api/v1/internal/sessions/close-sales` — durably marks rows `sales_closed = true`, writes closed tombstones for missing snapshots, expires `PENDING_PAYMENT` orders, fails `PENDING` payments, releases reserved seats, preserves `PAID`/`SOLD` history.
  - `POST /api/v1/internal/sessions/:sessionId/retire-inventory` — same durable closed-tombstone semantics for deleted draft or uncommitted sessions.

## RabbitMQ Publishing (`OrderPaid` v1)

- Reuses durable topic exchange `saas.events`, routing key `ticketing.order.paid.v1`, persistent UTF-8 JSON with envelope `data` (`amount` as decimal string, `tenantId` in envelope only).
- Uses `ConfirmChannel` publisher confirms and `FOR UPDATE SKIP LOCKED` lease claims on `payments`.
- Retries unpublished successful payments with bounded exponential backoff (`5s` up to `300s`) without altering `Order = PAID` or `Payment = SUCCESS`.
- Does **not** declare consumer queues belonging to future Audience or Notification services.

## Local, Docker & Integration Test Commands

```bash
npm run prisma:validate:ticketing
npm run prisma:generate:ticketing
npm run lint:ticketing
npm run typecheck:ticketing
npm run test:ticketing
npm run build:ticketing

# PostgreSQL concurrency & constraint integration tests (ONLY against an isolated _test database)
TICKETING_DATABASE_URL="postgresql://ticketing_app:PASSWORD@localhost:5434/ticketing_db_test?schema=public" \
npm run prisma:migrate:deploy:ticketing && \
TICKETING_DATABASE_URL="postgresql://ticketing_app:PASSWORD@localhost:5434/ticketing_db_test?schema=public" \
npm run test:integration:ticketing
```

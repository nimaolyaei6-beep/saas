# Event Management Service (`@event-saas/event-management-service`)

Independent NestJS microservice owning **`event_db`** in the Event SaaS platform.

## Owned Data (`event_db` — 5 Tables)

1. **`venues`** — System catalog venues (`is_catalog = true`, `tenant_id IS NULL`) and tenant-owned custom venues (`is_catalog = false`, `tenant_id IS NOT NULL`). Capacity is derived from `seats` (no `capacity` column).
2. **`seats`** — Physical seats belonging to a venue (`(venue_id, row_label, seat_number)` unique, `seat_number > 0`).
3. **`events`** — Tenant-owned events (`VARCHAR(50)` category, `DRAFT | PUBLISHED | CANCELLED | COMPLETED` status).
4. **`time_slots`** — Predefined daily local-time ranges (`starts_at < ends_at`, partial GiST exclusion constraint preventing overlapping active ranges). Seeded idempotently with `14:00–16:00`, `16:00–18:00`, `18:00–20:00`, `20:00–22:00`.
5. **`sessions`** — Scheduled occurrences connecting an event, venue, calendar date, and active time slot (`ticket_price BIGINT >= 0`, serialized as decimal strings in JSON). Unique per `(event_id, session_date, time_slot_id)` and `(venue_id, session_date, time_slot_id)`.

No cross-service foreign keys or direct queries to `identity_db` exist.

## Ticketing Service Boundary & Integration

Event Management integrates with the implemented **Ticketing Service** (`TICKETING_SERVICE_URL`, required) over internal REST (`x-internal-service-key`):

- **Owned by Event Management:** `venues`, `seats`, `events`, `time_slots`, `sessions`, public published event catalog APIs (`/api/v1/public/events*`), and read-only internal context API (`GET /api/v1/internal/sessions/:sessionId/ticketing-context`).
- **Owned by Ticketing Service:** `session_seats` (`AVAILABLE | RESERVED | SOLD`, `reserved_order_id`, `sales_closed`), `orders` (`PENDING_PAYMENT | PAID | PAYMENT_FAILED | EXPIRED`), `order_items`, and `payments` (`PENDING | SUCCESS | FAILED`, plus `OrderPaid` outbox columns).
- **Lifecycle synchronization (two-phase durable sagas, ZERO HTTP inside open Prisma transactions):**
  - `events` and `sessions` store technical sync metadata (`pending_operation`, `pending_operation_at`, `pending_operation_attempts`, `pending_operation_next_retry_at`, `pending_operation_last_error`) — no extra tables or Outbox table added.
  - `publishEvent` and `createSession` on a `PUBLISHED` event persist `PUBLISH` / `INIT_INVENTORY` with a lease, call batched Ticketing `syncSessionInventory` outside the transaction, reject `CLOSED_SKIPPED` or omitted items (`409 INVENTORY_SYNC_REJECTED`), and finalize only after every session confirms `SYNCED`.
  - `cancelEvent`, `cancelSession`, and `completeSession` persist `CANCEL` / `COMPLETE` first (causing Ticketing to fail closed via `salesEligible: false`), call batched Ticketing `close-sales` outside the transaction, and finalize only after Ticketing confirms.
  - `LifecycleReconciliationService` retries due pending operations automatically with bounded exponential backoff.
  - Limits: `5,000` seats/session, `200` sessions/batch, `50,000` total seats/batch, `2mb` Express JSON/urlencoded limit (`413 PAYLOAD_TOO_LARGE`).

## Identity & Access Control

- JWTs issued by Identity Service are verified using the shared `JWT_SECRET` (`HS256`).
- Platform-wide admin routes (`/api/v1/admin/*`) verify the caller's current account status (`ACTIVE`) and current `systemRole === PLATFORM_ADMIN` **live** against Identity's `GET /api/v1/auth/me` endpoint (forwarding the Bearer token, no caching, never logging tokens, failing closed with `503` on outage or malformed responses).
- Tenant-scoped routes (`/api/v1/tenants/:tenantId/*`) call Identity's internal API:
  `POST /api/v1/internal/tenants/:tenantId/context` with `x-internal-service-key` and `{ userId }`.
- `TenantAccessGuard` validates authorization (`tenantStatus === ACTIVE`, `isMember === true`, `memberRole` in `['OWNER', 'MANAGER']`). Commercial subscription entitlement (`subscriptionStatus === ACTIVE` and dynamic `maxActiveEvents`) is enforced separately inside `EventsService.publishEvent`, so expired tenants can still read, edit drafts, cancel, and close existing events.
- Any Identity timeout, outage, non-2xx, or malformed response fails closed with `503 SERVICE_UNAVAILABLE`.

## Concurrency & Lifecycle Guarantees

- **Strict lock ordering:**
  1. Tenant-scoped PostgreSQL advisory lock (`SELECT pg_advisory_xact_lock(hashtextextended(tenantId, 1))::text AS locked` via `$queryRaw`) — only in `publishEvent`.
  2. Parent `events` row (`SELECT ... FOR UPDATE`) — on all Event mutations and all Session mutations.
  3. `venues` row(s) (`SELECT ... FOR UPDATE`, sorted by UUID when locking multiple).
  4. `time_slots` row(s) (`SELECT ... FOR UPDATE`, sorted by UUID when locking multiple).
  5. `sessions` row (`SELECT ... FOR UPDATE`) — before Session updates, deletes, or transitions.
- Venue-only operations lock only `venues`; TimeSlot-only operations lock only `time_slots`.
- **Event aggregate status:** Computed by one shared rule (`computeEventAggregateStatus`): `PUBLISHED` if any session is `SCHEDULED`, `CANCELLED` if all remaining sessions are `CANCELLED`, `COMPLETED` if no session is `SCHEDULED` and at least one is `COMPLETED`. Individual session statuses are independent (`GET /api/v1/tenants/:tenantId/events/:eventId/sessions`).
- **Cancelling an event:** Only `SCHEDULED` sessions are cancelled (after Ticketing confirms `close-sales`); `COMPLETED` and previously `CANCELLED` sessions are preserved, and the parent `PUBLISHED` event status is recalculated via the shared aggregate rule.
- **Published-session creation policy:** Creating a new session on a `PUBLISHED` event remains permitted (concurrency-safe under the lock order above, syncing inventory to Ticketing before commit); editing/deleting sessions of non-`DRAFT` events is rejected.

## Local, Docker & Integration Test Commands

```bash
npm run prisma:validate:event
npm run prisma:generate:event
npm run lint:event
npm run typecheck:event
npm run test:event
npm run build:event

# PostgreSQL concurrency & constraint integration tests (ONLY against an isolated _test database)
EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public" \
npm run prisma:migrate:deploy:event && \
EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public" \
npm --workspace=@event-saas/event-management-service run test:integration
```

Container startup runs `prisma migrate deploy` automatically before launching `dist/src/main.js`. Never run destructive database commands against `event_db`.

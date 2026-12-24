# Event Management Service (`@event-saas/event-management-service`)

Independent NestJS microservice owning **`event_db`** in the Event SaaS platform.

## Owned Data (`event_db` — 5 Tables)

1. **`venues`** — System catalog venues (`is_catalog = true`, `tenant_id IS NULL`) and tenant-owned custom venues (`is_catalog = false`, `tenant_id IS NOT NULL`). Capacity is derived from `seats` (no `capacity` column).
2. **`seats`** — Physical seats belonging to a venue (`(venue_id, row_label, seat_number)` unique, `seat_number > 0`).
3. **`events`** — Tenant-owned events (`VARCHAR(50)` category, `DRAFT | PUBLISHED | CANCELLED | COMPLETED` status).
4. **`time_slots`** — Predefined daily local-time ranges (`starts_at < ends_at`, partial GiST exclusion constraint preventing overlapping active ranges). Seeded idempotently with `14:00–16:00`, `16:00–18:00`, `18:00–20:00`, `20:00–22:00`.
5. **`sessions`** — Scheduled occurrences connecting an event, venue, calendar date, and active time slot (`ticket_price BIGINT >= 0`, serialized as decimal strings in JSON). Unique per `(event_id, session_date, time_slot_id)` and `(venue_id, session_date, time_slot_id)`.

No cross-service foreign keys or direct queries to `identity_db` exist.

## Future Ticketing Service Boundary

Event Management intentionally does **not** own:

- `SessionSeats` or per-session seat availability
- `AVAILABLE`, `HELD`, `SOLD`, or `BLOCKED` seat statuses
- 10-minute temporary reservation holds
- Orders, tickets, payments, or refunds

When the future Ticketing Service prepares inventory for a Session, it must create its own `SessionSeats` records referencing:

- Event Management's `session.id` (external UUID)
- Event Management's `seat.id` (external UUID)
- A **snapshot** of `row_label` and `seat_number` so historical tickets never change when a venue layout is later edited
- Session-specific status (`AVAILABLE`, `HELD`, `SOLD`, `BLOCKED`)

Organizer requests to block a specific seat for a specific Session must be handled in Ticketing, never by modifying `seats`.

## Identity & Access Control

- JWTs issued by Identity Service are verified using the shared `JWT_SECRET` (`HS256`).
- Platform-wide admin routes (`/api/v1/admin/*`) require `systemRole === PLATFORM_ADMIN` from the signed JWT.
- Tenant-scoped routes (`/api/v1/tenants/:tenantId/*`) call Identity's internal API:
  `POST /api/v1/internal/tenants/:tenantId/context` with `x-internal-service-key` and `{ userId }`.
- Access requires `tenantStatus === ACTIVE`, `isMember === true`, `memberRole` in `['OWNER', 'MANAGER']`, and `subscriptionStatus === ACTIVE` (explicitly checked even if numeric plan limits are returned).
- Any Identity timeout, outage, non-2xx, or malformed response fails closed with `503 SERVICE_UNAVAILABLE`.

## Concurrency & Lifecycle Guarantees

- **Active-event quota:** Only `PUBLISHED` events count against `maxActiveEvents`. Publishing acquires a transaction-scoped PostgreSQL advisory lock (`pg_advisory_xact_lock`) per tenant before counting `PUBLISHED` events and updating status.
- **Venue/seat locking:** Editing/replacing seats, archiving, deleting venues, and creating sessions all lock the `venues` row (`SELECT ... FOR UPDATE`) inside a database transaction so concurrent requests cannot violate the "no `SCHEDULED` sessions" rule.
- **Session/Event transitions:** Cancelling a published event cancels all remaining `SCHEDULED` sessions in the same transaction. Cancelling the last session moves the parent event to `CANCELLED`; completing/cancelling all sessions with at least one `COMPLETED` moves it to `COMPLETED`. Local scheduling state only—Ticketing cancellation/refunds will be integrated once Ticketing exists.

## Local & Docker Commands

```bash
npm run prisma:validate:event
npm run prisma:generate:event
npm run lint:event
npm run test:event
npm run build:event
```

Container startup runs `prisma migrate deploy` automatically before launching `dist/src/main.js`. Never run destructive database commands against `event_db`.

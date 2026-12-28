# Audience & Marketing Service (`@event-saas/audience-marketing-service`)

Independent microservice (port `3004`, dedicated PostgreSQL database `audience_db`).

## Business Tables (Exact 6)
1. `audience_profiles` — Per-tenant customer aggregates (`UNIQUE(tenant_id, user_id)`).
2. `purchase_history` — Authoritative successful orders from `OrderPaid` (`UNIQUE(order_id)`). Intentionally retains `event_title` as a historical snapshot captured at purchase time.
3. `segments` — Tenant-scoped customer segments (`UNIQUE(tenant_id, name)`). Only CRUD is implemented; **Segment Preview is not currently implemented**.
4. `campaigns` — Tenant marketing campaigns (`IN_APP` | `SMS_MOCK`, mock/demo channels only).
5. `campaign_recipients` — Recipient snapshot (populated atomically inside PostgreSQL via `INSERT ... SELECT`), Audience-side outbox fields, and inbound delivery result idempotency fields (`PRIMARY KEY(campaign_id, user_id)`).
6. `waitlist_entries` — Interest-only demand records for genuinely sold-out sessions (`PRIMARY KEY(session_id, user_id)`). No automatic seat allocation, purchase, or notifications.

## RabbitMQ Topology
- Shared exchange: `saas.events` (`topic`, `durable: true`)
- Inbound queues owned by Audience (with DLX `audience.dlx` and ConfirmChannel-backed persistent mandatory retries + bounded exponential backoff reconnection):
  - `audience.order.paid.v1.queue` ← `ticketing.order.paid.v1`
  - `audience.campaign.delivery-result.v1.queue` ← `notification.campaign.delivery-result.v1`
- Outbound message (does NOT create Notification's queue; Notification Service is not implemented yet):
  - `CampaignMessageRequested` → `audience.campaign.message-requested.v1`
  - Published via confirm channel with `persistent: true` and `mandatory: true`.

## REST APIs (`/api/v1`)
- CRM: `GET /tenants/:tenantId/audience/customers`, `/:userId`, `/:userId/purchases`
- Segments (CRUD only — no Preview endpoint): `GET/POST /tenants/:tenantId/segments`, `PATCH/DELETE /tenants/:tenantId/segments/:segmentId`
- Campaigns: `GET/POST /tenants/:tenantId/campaigns`, `GET /:campaignId`, `GET /:campaignId/recipients`
- Waitlist (Customer): `POST/DELETE /sessions/:sessionId/waitlist`
- Waitlist (Organizer): `GET /tenants/:tenantId/sessions/:sessionId/waitlist`
- Health: `GET /health`

## Integration Tests
`npm run test:integration` executes `test/integration/*.integration.spec.ts` and requires a live dedicated PostgreSQL database whose name ends with `_test` (configured via `AUDIENCE_DATABASE_URL`, e.g., `postgresql://audience_app:PASSWORD@localhost:5435/audience_db_test?schema=public`) with migrations applied.

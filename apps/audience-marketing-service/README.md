# Audience & Marketing Service (`@event-saas/audience-marketing-service`)

Independent microservice (port `3004`, dedicated PostgreSQL database `audience_db`).

## Business Tables (Exact 6)
1. `audience_profiles` — Per-tenant customer aggregates (`UNIQUE(tenant_id, user_id)`).
2. `purchase_history` — Authoritative successful orders from `OrderPaid` (`UNIQUE(order_id)`).
3. `segments` — Tenant-scoped customer segments (`UNIQUE(tenant_id, name)`).
4. `campaigns` — Tenant marketing campaigns (`IN_APP` | `SMS_MOCK`).
5. `campaign_recipients` — Recipient snapshot, Audience-side outbox fields, and inbound delivery result idempotency fields (`PRIMARY KEY(campaign_id, user_id)`).
6. `waitlist_entries` — Demand records for genuinely sold-out sessions (`PRIMARY KEY(session_id, user_id)`).

## RabbitMQ Topology
- Shared exchange: `saas.events` (`topic`, `durable: true`)
- Inbound queues owned by Audience (with DLX `audience.dlx`):
  - `audience.order.paid.v1.queue` ← `ticketing.order.paid.v1`
  - `audience.campaign.delivery-result.v1.queue` ← `notification.campaign.delivery-result.v1`
- Outbound message (does NOT create Notification's queue):
  - `CampaignMessageRequested` → `audience.campaign.message-requested.v1`
  - Published via confirm channel with `persistent: true` and `mandatory: true`.

## REST APIs (`/api/v1`)
- CRM: `GET /tenants/:tenantId/audience/customers`, `/:userId`, `/:userId/purchases`
- Segments: `GET/POST /tenants/:tenantId/segments`, `PATCH/DELETE /tenants/:tenantId/segments/:segmentId`
- Campaigns: `GET/POST /tenants/:tenantId/campaigns`, `GET /:campaignId`, `GET /:campaignId/recipients`
- Waitlist (Customer): `POST/DELETE /sessions/:sessionId/waitlist`
- Waitlist (Organizer): `GET /tenants/:tenantId/sessions/:sessionId/waitlist`
- Health: `GET /health`

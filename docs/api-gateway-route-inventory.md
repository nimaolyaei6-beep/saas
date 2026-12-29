# API Gateway Route Inventory

Derived directly from all 31 controller files (`91` total HTTP route method decorators) across the five microservices:

| Service | Total Controller Routes | Health (Excluded) | Internal (Blocked) | External Allowlisted |
|---|---:|---:|---:|---:|
| `identity-service` | 21 | 1 | 1 | 19 |
| `event-management-service` | 39 | 1 | 1 | 37 |
| `ticketing-service` | 11 | 1 | 3 | 7 |
| `audience-marketing-service` | 15 | 1 | 0 | 14 |
| `notification-service` | 5 | 1 | 0 | 4 |
| **Total** | **91** | **5** | **5** | **81** |

All upstream services use `app.setGlobalPrefix('api/v1', { exclude: [{ path: 'health', method: RequestMethod.GET }] })` and register `JwtAuthGuard` as a global `APP_GUARD`. Only routes decorated with `@Public()` bypass `JwtAuthGuard`.

---

## Excluded Health Endpoints (5)

Not proxied through the API Gateway (the Gateway exposes its own `GET /health`):

- `identity-service`: `GET /health` (`HealthController`)
- `event-management-service`: `GET /health` (`HealthController`)
- `ticketing-service`: `GET /health` (`HealthController`)
- `audience-marketing-service`: `GET /health` (`HealthController`)
- `notification-service`: `GET /health` (`HealthController`)

## Blocked Internal Service-to-Service Endpoints (5)

Marked `@Public()` only to bypass JWT; guarded by `InternalServiceKeyGuard` (`x-internal-service-key`). Explicitly blocked by the Gateway:

- `identity-service`: `POST /api/v1/internal/tenants/:tenantId/context` (`InternalController`)
- `event-management-service`: `GET /api/v1/internal/sessions/:sessionId/ticketing-context` (`InternalSessionsController`)
- `ticketing-service`: `PUT /api/v1/internal/sessions/inventory` (`InternalSessionsController`)
- `ticketing-service`: `POST /api/v1/internal/sessions/close-sales` (`InternalSessionsController`)
- `ticketing-service`: `POST /api/v1/internal/sessions/:sessionId/retire-inventory` (`InternalSessionsController`)

---

## Allowlisted External Routes (81)

### Identity & Tenant (`identity-service` — 19 routes)

| Method | Gateway Path | Upstream Path | Source Controller | Existing Auth / Guard Behavior |
|---|---|---|---|---|
| `POST` | `/api/v1/identity/auth/register` | `/api/v1/auth/register` | `AuthController` | Public (`@Public`); throttled via `ThrottlerGuard` (`auth`) |
| `POST` | `/api/v1/identity/auth/login` | `/api/v1/auth/login` | `AuthController` | Public (`@Public`); throttled via `ThrottlerGuard` (`auth`) |
| `GET` | `/api/v1/identity/auth/me` | `/api/v1/auth/me` | `AuthController` | Global `JwtAuthGuard` (verifies live user status in DB) |
| `GET` | `/api/v1/identity/plans` | `/api/v1/plans` | `PlansController` | Public (`@Public`) |
| `GET` | `/api/v1/identity/admin/plans` | `/api/v1/admin/plans` | `AdminPlansController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `POST` | `/api/v1/identity/admin/plans` | `/api/v1/admin/plans` | `AdminPlansController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `PATCH` | `/api/v1/identity/admin/plans/:planId` | `/api/v1/admin/plans/:planId` | `AdminPlansController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `GET` | `/api/v1/identity/admin/tenants` | `/api/v1/admin/tenants` | `AdminTenantsController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `PATCH` | `/api/v1/identity/admin/tenants/:tenantId/status` | `/api/v1/admin/tenants/:tenantId/status` | `AdminTenantsController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `PATCH` | `/api/v1/identity/admin/users/:userId/status` | `/api/v1/admin/users/:userId/status` | `AdminUsersController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `POST` | `/api/v1/identity/tenants` | `/api/v1/tenants` | `TenantsController` | Global `JwtAuthGuard` |
| `GET` | `/api/v1/identity/tenants/mine` | `/api/v1/tenants/mine` | `TenantsController` | Global `JwtAuthGuard` (static route matched before `:tenantId`) |
| `GET` | `/api/v1/identity/tenants/:tenantId` | `/api/v1/tenants/:tenantId` | `TenantsController` | `JwtAuthGuard` + `TenantAccessGuard` (`OWNER`, `MANAGER`) |
| `PATCH` | `/api/v1/identity/tenants/:tenantId` | `/api/v1/tenants/:tenantId` | `TenantsController` | `JwtAuthGuard` + `TenantAccessGuard` (`OWNER`) |
| `GET` | `/api/v1/identity/tenants/:tenantId/subscription` | `/api/v1/tenants/:tenantId/subscription` | `SubscriptionsController` | `JwtAuthGuard` + `TenantAccessGuard` (`OWNER`, `MANAGER`) |
| `POST` | `/api/v1/identity/tenants/:tenantId/subscriptions` | `/api/v1/tenants/:tenantId/subscriptions` | `SubscriptionsController` | `JwtAuthGuard` + `TenantAccessGuard` (`OWNER`) |
| `GET` | `/api/v1/identity/tenants/:tenantId/members` | `/api/v1/tenants/:tenantId/members` | `TenantMembersController` | `JwtAuthGuard` + `TenantAccessGuard` (`OWNER`, `MANAGER`) |
| `POST` | `/api/v1/identity/tenants/:tenantId/manager` | `/api/v1/tenants/:tenantId/manager` | `TenantMembersController` | `JwtAuthGuard` + `TenantAccessGuard` (`OWNER`) |
| `DELETE` | `/api/v1/identity/tenants/:tenantId/manager/:userId` | `/api/v1/tenants/:tenantId/manager/:userId` | `TenantMembersController` | `JwtAuthGuard` + `TenantAccessGuard` (`OWNER`) |

### Event Management (`event-management-service` — 37 routes)

| Method | Gateway Path | Upstream Path | Source Controller | Existing Auth / Guard Behavior |
|---|---|---|---|---|
| `GET` | `/api/v1/event-management/public/events` | `/api/v1/public/events` | `PublicEventsController` | Public (`@Public` on controller) |
| `GET` | `/api/v1/event-management/public/events/:eventId` | `/api/v1/public/events/:eventId` | `PublicEventsController` | Public (`@Public` on controller) |
| `GET` | `/api/v1/event-management/public/events/:eventId/sessions` | `/api/v1/public/events/:eventId/sessions` | `PublicEventsController` | Public (`@Public` on controller) |
| `GET` | `/api/v1/event-management/venues/catalog` | `/api/v1/venues/catalog` | `VenueCatalogController` | Global `JwtAuthGuard` (**NOT public**) |
| `GET` | `/api/v1/event-management/tenants/:tenantId/events` | `/api/v1/tenants/:tenantId/events` | `EventsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/event-management/tenants/:tenantId/events` | `/api/v1/tenants/:tenantId/events` | `EventsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/event-management/tenants/:tenantId/events/:eventId` | `/api/v1/tenants/:tenantId/events/:eventId` | `EventsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `PATCH` | `/api/v1/event-management/tenants/:tenantId/events/:eventId` | `/api/v1/tenants/:tenantId/events/:eventId` | `EventsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `DELETE` | `/api/v1/event-management/tenants/:tenantId/events/:eventId` | `/api/v1/tenants/:tenantId/events/:eventId` | `EventsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/event-management/tenants/:tenantId/events/:eventId/publish` | `/api/v1/tenants/:tenantId/events/:eventId/publish` | `EventsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/event-management/tenants/:tenantId/events/:eventId/cancel` | `/api/v1/tenants/:tenantId/events/:eventId/cancel` | `EventsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/event-management/tenants/:tenantId/events/:eventId/complete` | `/api/v1/tenants/:tenantId/events/:eventId/complete` | `EventsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/event-management/tenants/:tenantId/events/:eventId/sessions` | `/api/v1/tenants/:tenantId/events/:eventId/sessions` | `SessionsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/event-management/tenants/:tenantId/events/:eventId/sessions` | `/api/v1/tenants/:tenantId/events/:eventId/sessions` | `SessionsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/event-management/tenants/:tenantId/sessions/:sessionId` | `/api/v1/tenants/:tenantId/sessions/:sessionId` | `SessionsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `PATCH` | `/api/v1/event-management/tenants/:tenantId/sessions/:sessionId` | `/api/v1/tenants/:tenantId/sessions/:sessionId` | `SessionsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `DELETE` | `/api/v1/event-management/tenants/:tenantId/sessions/:sessionId` | `/api/v1/tenants/:tenantId/sessions/:sessionId` | `SessionsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/event-management/tenants/:tenantId/sessions/:sessionId/cancel` | `/api/v1/tenants/:tenantId/sessions/:sessionId/cancel` | `SessionsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/event-management/tenants/:tenantId/sessions/:sessionId/complete` | `/api/v1/tenants/:tenantId/sessions/:sessionId/complete` | `SessionsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/event-management/tenants/:tenantId/time-slots` | `/api/v1/tenants/:tenantId/time-slots` | `TenantTimeSlotsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/event-management/admin/time-slots` | `/api/v1/admin/time-slots` | `AdminTimeSlotsController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `POST` | `/api/v1/event-management/admin/time-slots` | `/api/v1/admin/time-slots` | `AdminTimeSlotsController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `PATCH` | `/api/v1/event-management/admin/time-slots/:timeSlotId` | `/api/v1/admin/time-slots/:timeSlotId` | `AdminTimeSlotsController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `POST` | `/api/v1/event-management/admin/time-slots/:timeSlotId/deactivate` | `/api/v1/admin/time-slots/:timeSlotId/deactivate` | `AdminTimeSlotsController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `DELETE` | `/api/v1/event-management/admin/time-slots/:timeSlotId` | `/api/v1/admin/time-slots/:timeSlotId` | `AdminTimeSlotsController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `GET` | `/api/v1/event-management/tenants/:tenantId/venues` | `/api/v1/tenants/:tenantId/venues` | `TenantVenuesController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/event-management/tenants/:tenantId/venues` | `/api/v1/tenants/:tenantId/venues` | `TenantVenuesController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/event-management/tenants/:tenantId/venues/:venueId` | `/api/v1/tenants/:tenantId/venues/:venueId` | `TenantVenuesController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `PATCH` | `/api/v1/event-management/tenants/:tenantId/venues/:venueId` | `/api/v1/tenants/:tenantId/venues/:venueId` | `TenantVenuesController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `PUT` | `/api/v1/event-management/tenants/:tenantId/venues/:venueId/seats` | `/api/v1/tenants/:tenantId/venues/:venueId/seats` | `TenantVenuesController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `DELETE` | `/api/v1/event-management/tenants/:tenantId/venues/:venueId` | `/api/v1/tenants/:tenantId/venues/:venueId` | `TenantVenuesController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/event-management/admin/venue-catalog` | `/api/v1/admin/venue-catalog` | `AdminVenueCatalogController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `POST` | `/api/v1/event-management/admin/venue-catalog` | `/api/v1/admin/venue-catalog` | `AdminVenueCatalogController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `PATCH` | `/api/v1/event-management/admin/venue-catalog/:venueId` | `/api/v1/admin/venue-catalog/:venueId` | `AdminVenueCatalogController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `PUT` | `/api/v1/event-management/admin/venue-catalog/:venueId/seats` | `/api/v1/admin/venue-catalog/:venueId/seats` | `AdminVenueCatalogController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `POST` | `/api/v1/event-management/admin/venue-catalog/:venueId/archive` | `/api/v1/admin/venue-catalog/:venueId/archive` | `AdminVenueCatalogController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |
| `DELETE` | `/api/v1/event-management/admin/venue-catalog/:venueId` | `/api/v1/admin/venue-catalog/:venueId` | `AdminVenueCatalogController` | `JwtAuthGuard` + `SystemRolesGuard` (`PLATFORM_ADMIN`) |

### Ticketing (`ticketing-service` — 7 routes)

| Method | Gateway Path | Upstream Path | Source Controller | Existing Auth / Guard Behavior |
|---|---|---|---|---|
| `GET` | `/api/v1/ticketing/public/sessions/:sessionId/seats` | `/api/v1/public/sessions/:sessionId/seats` | `PublicSessionSeatsController` | Public (`@Public` on controller) |
| `POST` | `/api/v1/ticketing/orders` | `/api/v1/orders` | `OrdersController` | Global `JwtAuthGuard` (verifies via Identity) |
| `GET` | `/api/v1/ticketing/orders/:orderId` | `/api/v1/orders/:orderId` | `OrdersController` | Global `JwtAuthGuard` (verifies via Identity) |
| `GET` | `/api/v1/ticketing/me/orders` | `/api/v1/me/orders` | `OrdersController` | Global `JwtAuthGuard` (verifies via Identity) |
| `POST` | `/api/v1/ticketing/orders/:orderId/pay` | `/api/v1/orders/:orderId/pay` | `PaymentsController` | Global `JwtAuthGuard`; forwards `x-mock-payment-outcome` (non-prod only) |
| `GET` | `/api/v1/ticketing/tenants/:tenantId/orders` | `/api/v1/tenants/:tenantId/orders` | `TenantSalesController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/ticketing/tenants/:tenantId/sessions/:sessionId/sales-summary` | `/api/v1/tenants/:tenantId/sessions/:sessionId/sales-summary` | `TenantSalesController` | `JwtAuthGuard` + `TenantAccessGuard` |

### Audience & Marketing (`audience-service` — 14 routes)

| Method | Gateway Path | Upstream Path | Source Controller | Existing Auth / Guard Behavior |
|---|---|---|---|---|
| `GET` | `/api/v1/audience/tenants/:tenantId/campaigns` | `/api/v1/tenants/:tenantId/campaigns` | `CampaignsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/audience/tenants/:tenantId/campaigns` | `/api/v1/tenants/:tenantId/campaigns` | `CampaignsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/audience/tenants/:tenantId/campaigns/:campaignId` | `/api/v1/tenants/:tenantId/campaigns/:campaignId` | `CampaignsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/audience/tenants/:tenantId/campaigns/:campaignId/recipients` | `/api/v1/tenants/:tenantId/campaigns/:campaignId/recipients` | `CampaignsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/audience/tenants/:tenantId/audience/customers` | `/api/v1/tenants/:tenantId/audience/customers` | `CustomersController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/audience/tenants/:tenantId/audience/customers/:userId` | `/api/v1/tenants/:tenantId/audience/customers/:userId` | `CustomersController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/audience/tenants/:tenantId/audience/customers/:userId/purchases` | `/api/v1/tenants/:tenantId/audience/customers/:userId/purchases` | `CustomersController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `GET` | `/api/v1/audience/tenants/:tenantId/segments` | `/api/v1/tenants/:tenantId/segments` | `SegmentsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `POST` | `/api/v1/audience/tenants/:tenantId/segments` | `/api/v1/tenants/:tenantId/segments` | `SegmentsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `PATCH` | `/api/v1/audience/tenants/:tenantId/segments/:segmentId` | `/api/v1/tenants/:tenantId/segments/:segmentId` | `SegmentsController` | `JwtAuthGuard` + `TenantAccessGuard` |
| `DELETE` | `/api/v1/audience/tenants/:tenantId/segments/:segmentId` | `/api/v1/tenants/:tenantId/segments/:segmentId` | `SegmentsController` | `JwtAuthGuard` + `TenantAccessGuard` (`204 No Content`) |
| `POST` | `/api/v1/audience/sessions/:sessionId/waitlist` | `/api/v1/sessions/:sessionId/waitlist` | `WaitlistController` | Global `JwtAuthGuard` (verifies via Identity) |
| `DELETE` | `/api/v1/audience/sessions/:sessionId/waitlist` | `/api/v1/sessions/:sessionId/waitlist` | `WaitlistController` | Global `JwtAuthGuard` (verifies via Identity) |
| `GET` | `/api/v1/audience/tenants/:tenantId/sessions/:sessionId/waitlist` | `/api/v1/tenants/:tenantId/sessions/:sessionId/waitlist` | `TenantWaitlistController` | `JwtAuthGuard` + `TenantAccessGuard` (`OWNER`, `MANAGER`) |

### Notification (`notification-service` — 4 routes)

| Method | Gateway Path | Upstream Path | Source Controller | Existing Auth / Guard Behavior |
|---|---|---|---|---|
| `GET` | `/api/v1/notification/notifications` | `/api/v1/notifications` | `NotificationsController` | Global `JwtAuthGuard` (verifies via Identity) |
| `GET` | `/api/v1/notification/notifications/unread` | `/api/v1/notifications/unread` | `NotificationsController` | Global `JwtAuthGuard` (static route matched before `:notificationId`) |
| `PATCH` | `/api/v1/notification/notifications/:notificationId/read` | `/api/v1/notifications/:notificationId/read` | `NotificationsController` | Global `JwtAuthGuard` (verifies via Identity) |
| `GET` | `/api/v1/notification/tenants/:tenantId/campaigns/:campaignId/recipients/:recipientUserId/delivery-attempts` | `/api/v1/tenants/:tenantId/campaigns/:campaignId/recipients/:recipientUserId/delivery-attempts` | `OrganizerDeliveryHistoryController` | `JwtAuthGuard` + `TenantAccessGuard` |

# API Gateway (`apps/api-gateway`)

The **API Gateway** (`@event-saas/api-gateway`) is a standalone NestJS 12 / Express 5 reverse proxy that serves as the **single HTTP entry point** for the future Frontend.

> **Frontend Base URL**: `http://localhost:3000/api/v1`  
> The Frontend must communicate with the backend through this single base URL rather than calling the five individual microservices directly.

---

## Architecture & Responsibility Boundaries

- **Technology stack**: NestJS 12.7.6, Express 5.1.0, TypeScript 5.9.3 (strict, ESM/NodeNext), `http-proxy-middleware` 4.2.2 (built on `httpxy`), Node.js 26 Docker runtime.
- **No database / no Redis / no RabbitMQ**: The Gateway has no PostgreSQL database, no Prisma schema, no migrations, no RabbitMQ connection, and no dependency on `@event-saas/messaging-contracts`. Existing asynchronous event communication on the durable `saas.events` topic exchange continues unchanged between microservices.
- **No business logic / no BFF aggregation**: Each request maps 1:1 to a single upstream microservice using an explicit route allowlist.
- **Streaming proxy**: Configured with `bodyParser: false` so request bodies stream byte-for-byte without buffering or re-serialization. Responses are never cached and failed requests are **never automatically retried** (preventing duplicate orders or payments).

### Why `http-proxy-middleware@4.2.2`

`http-proxy-middleware@4.2.2` explicitly targets Node.js `^22.15.0 || ^24.0.0 || >=26.0.0`, is built on the maintained `httpxy` engine (avoiding legacy `http-proxy` deprecations), supports Express 5 middleware semantics, and provides `ejectPlugins: true` so the Gateway can emit its own sanitized JSON error envelopes and structured logs without default plain-text error leakage.

---

## Upstream Namespace Mapping

The Gateway removes the external service namespace segment and forwards the remainder under the target service's existing `/api/v1` prefix (never producing `/api/v1/api/v1/...`).

| External Gateway Prefix | Compose Service Name | Default Upstream URL |
|---|---|---|
| `/api/v1/identity/*` | `identity-service` | `http://identity-service:3001` |
| `/api/v1/event-management/*` | `event-management-service` | `http://event-management-service:3002` |
| `/api/v1/ticketing/*` | `ticketing-service` | `http://ticketing-service:3003` |
| `/api/v1/audience/*` | `audience-service` | `http://audience-service:3004` |
| `/api/v1/notification/*` | `notification-service` | `http://notification-service:3005` |

> Note: The Audience Docker Compose service name is `audience-service` (workspace directory `apps/audience-marketing-service`).

### Path-Rewriting Examples

| Client Request | Upstream Request |
|---|---|
| `POST /api/v1/identity/auth/login` | `POST http://identity-service:3001/api/v1/auth/login` |
| `GET /api/v1/event-management/public/events` | `GET http://event-management-service:3002/api/v1/public/events` |
| `POST /api/v1/ticketing/orders` | `POST http://ticketing-service:3003/api/v1/orders` |
| `GET /api/v1/ticketing/public/sessions/:sessionId/seats` | `GET http://ticketing-service:3003/api/v1/public/sessions/:sessionId/seats` |
| `GET /api/v1/audience/tenants/:tenantId/campaigns` | `GET http://audience-service:3004/api/v1/tenants/:tenantId/campaigns` |
| `GET /api/v1/notification/notifications` | `GET http://notification-service:3005/api/v1/notifications` |

Query parameters (including repeated query parameters), URL path parameters, HTTP methods, request bodies, response bodies, status codes, and end-to-end headers are preserved verbatim.

---

## Strict Allowlist Route Registry

All externally accessible routes are explicitly enumerated in `apps/api-gateway/src/routing/routes.registry.ts`.

See **[`docs/api-gateway-route-inventory.md`](./api-gateway-route-inventory.md)** for the full table of all **81** allowlisted routes, their source controllers, and their existing downstream authentication/authorization rules.

- Static routes (e.g., `/tenants/mine`, `/notifications/unread`) are matched strictly before dynamic `:param` routes regardless of registration order.
- Unknown paths, unknown HTTP methods, downstream `/health`, and downstream `/docs` endpoints return `404 ROUTE_NOT_FOUND` without contacting any upstream service.

---

## Internal Endpoint Security

Five internal service-to-service endpoints (guarded downstream by `InternalServiceKeyGuard` and `x-internal-service-key`) are **never** exposed through the Gateway:

- `POST /api/v1/internal/tenants/:tenantId/context` (Identity)
- `GET /api/v1/internal/sessions/:sessionId/ticketing-context` (Event Management)
- `PUT /api/v1/internal/sessions/inventory` (Ticketing)
- `POST /api/v1/internal/sessions/close-sales` (Ticketing)
- `POST /api/v1/internal/sessions/:sessionId/retire-inventory` (Ticketing)

Defense-in-depth protections enforced before any proxy dispatch:
1. None of the five internal endpoints exist in `ROUTE_REGISTRY` (enforced at startup by `RouteMatcher` and verified by unit tests).
2. Any path containing an `internal` path segment (case-insensitive) under a service namespace is rejected with `403 FORBIDDEN_INTERNAL_ROUTE`.
3. Encoded separators (`%2f`, `%5c`), backslashes, encoded dots (`%2e`), double-encoding (`%25`), null bytes (`%00`), CR/LF, fragments (`#`), empty segments (`//`), malformed percent-encoding, and `.` / `..` traversal segments are rejected with `400 INVALID_REQUEST_PATH`.
4. `x-internal-service-key` is stripped from every incoming request both in the dispatch middleware and in the `proxyReq` hook, and is excluded from CORS allowed headers.
5. `INTERNAL_SERVICE_KEY` is never configured, passed to, or logged by the Gateway.

---

## Authentication & Authorization

The Gateway does **not** issue, refresh, decode, or validate JWTs and requires no `JWT_SECRET`.

- The `Authorization` header is forwarded unchanged to the destination microservice.
- Public routes remain callable without a JWT.
- Protected routes (including `GET /api/v1/event-management/venues/catalog`, which is protected by Event Management's global `JwtAuthGuard`) reach the microservice guard untouched.
- Existing service-specific guards remain authoritative:
  - **Identity**: `JwtAuthGuard` verifies JWT signature and checks live user status/role in PostgreSQL.
  - **Event Management**: `JwtAuthGuard` verifies HS256 JWT signature and claims.
  - **Ticketing, Audience, Notification**: `JwtAuthGuard` verifies HS256 JWT signature and confirms user status via Identity.
  - `TenantAccessGuard` and `SystemRolesGuard` continue to enforce tenant and `PLATFORM_ADMIN` policies downstream.

---

## Headers, Mock Payment Header & CORS

Preserved headers include `Authorization`, `Content-Type`, `Accept`, `x-request-id`, and `x-mock-payment-outcome`. Hop-by-hop headers are handled by the proxy library. `x-internal-service-key` is always removed.

### `x-mock-payment-outcome`
Forwarded unchanged to `ticketing-service` for non-production payment testing. The Gateway does not interpret this header or simulate payments.

### CORS Configuration
Configured centrally using the existing `CORS_ORIGINS` comma-separated environment variable:
- Wildcard `*` entries are stripped so credentials are never paired with `*`.
- `credentials: true` is enabled only when explicit origins are configured.
- Allowed methods: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`.
- Allowed headers: `Content-Type`, `Authorization`, `Accept`, `x-request-id`, `x-mock-payment-outcome`. (`x-internal-service-key` is excluded.)
- Exposed headers: `x-request-id`.
- `OPTIONS` preflight requests are handled directly at the Gateway and not forwarded to microservices.

---

## Request IDs, Logging & Error Handling

### Request IDs
Each request accepts a validated incoming `x-request-id` (`/^[A-Za-z0-9._-]{1,128}$/`) or generates a UUID. The ID is forwarded to the upstream and returned in the response `x-request-id` header.

### Sanitized Logging
Logs contain only `requestId`, `method`, `service`, `route` (template/sanitized path without query string), `statusCode`, `durationMs`, and `outcome`. Sensitive headers, tokens, cookies, bodies, query strings, secrets, and internal URLs are never logged.

### Error Responses
- **Upstream HTTP responses (including 4xx/5xx)**: Streamed back verbatim without altering status, headers, or error envelope.
- **Gateway network/routing errors**: Return the standard repository error envelope (`{ success: false, error: { code, message }, timestamp, path }`) with no internal hostnames, socket details, or stack traces:
  - `400 INVALID_REQUEST_PATH` — Malformed or suspicious encoded path.
  - `403 FORBIDDEN_INTERNAL_ROUTE` — Blocked `internal` path segment.
  - `404 ROUTE_NOT_FOUND` — Path or method not in allowlist.
  - `502 UPSTREAM_UNAVAILABLE` — Connection refused, DNS error, or connection reset.
  - `504 UPSTREAM_TIMEOUT` — Upstream exceeded `API_GATEWAY_TIMEOUT_MS`.

---

## Health Endpoint & OpenAPI Docs

- `GET /health` (outside `/api/v1`, no JWT required) returns `{ "status": "ok", "service": "api-gateway", "timestamp": "..." }`. It reports only the Gateway's own status and does not depend on upstream availability.
- When `SWAGGER_ENABLED=true`, OpenAPI docs generated strictly from `ROUTE_REGISTRY` are served at `/docs`. Downstream `/docs` endpoints are never proxied.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `NODE_ENV` | `development` (`production` in Docker) | Runtime environment (`development`, `production`, `test`) |
| `API_GATEWAY_PORT` | `3000` | Port the Gateway listens on |
| `API_GATEWAY_TIMEOUT_MS` | `10000` | Per-request upstream timeout in milliseconds |
| `API_GATEWAY_IDENTITY_URL` | `http://identity-service:3001` | Upstream base URL for Identity |
| `API_GATEWAY_EVENT_MANAGEMENT_URL` | `http://event-management-service:3002` | Upstream base URL for Event Management |
| `API_GATEWAY_TICKETING_URL` | `http://ticketing-service:3003` | Upstream base URL for Ticketing |
| `API_GATEWAY_AUDIENCE_URL` | `http://audience-service:3004` | Upstream base URL for Audience |
| `API_GATEWAY_NOTIFICATION_URL` | `http://notification-service:3005` | Upstream base URL for Notification |
| `CORS_ORIGINS` | `""` | Comma-separated list of explicit allowed browser origins |
| `SWAGGER_ENABLED` | `true` in dev/test, `false` in prod | Toggle Gateway OpenAPI UI at `/docs` |

No secrets (`JWT_SECRET`, `INTERNAL_SERVICE_KEY`, DB URLs, RabbitMQ credentials) are accepted or required by the Gateway.

---

## Local Development, Docker & Tests

```bash
# Start full stack (requires your existing local .env for the five microservices)
docker compose up -d --build

# Gateway-only commands
npm run build:gateway
npm run typecheck:gateway
npm run test:gateway
npm run test:integration:gateway
npm run start:gateway
```

Existing published microservice ports (`3001`–`3005`) are preserved for direct local troubleshooting, while the Frontend should target `http://localhost:3000/api/v1`.

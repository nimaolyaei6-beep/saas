# ==============================================================================
# API Gateway - Independent Production Dockerfile
# Base image: Node.js 26 LTS (Debian Bookworm Slim)
# Build context: monorepo root
# ==============================================================================

FROM node:26-bookworm-slim AS builder

WORKDIR /app

# Copy all workspace manifests first so npm ci can validate the full workspace graph
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/messaging-contracts/package.json packages/messaging-contracts/
COPY apps/identity-service/package.json apps/identity-service/
COPY apps/event-management-service/package.json apps/event-management-service/
COPY apps/ticketing-service/package.json apps/ticketing-service/
COPY apps/audience-marketing-service/package.json apps/audience-marketing-service/
COPY apps/notification-service/package.json apps/notification-service/
COPY apps/api-gateway/package.json apps/api-gateway/

# Install exact lockfile-pinned dependencies for api-gateway workspace only
RUN npm ci \
    --workspace=@event-saas/api-gateway \
    --include-workspace-root

# Copy api-gateway sources only (no DB schemas, no secrets, no other services)
COPY apps/api-gateway/ apps/api-gateway/

# Compile TypeScript production bundle
RUN npm --workspace=@event-saas/api-gateway run build

# ------------------------------------------------------------------------------
# Runtime Stage
# ------------------------------------------------------------------------------
FROM node:26-bookworm-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV API_GATEWAY_PORT=3000

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Copy workspace manifests, node_modules, and compiled api-gateway output
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/api-gateway/package.json ./apps/api-gateway/package.json
COPY --from=builder /app/apps/api-gateway/dist ./apps/api-gateway/dist

RUN chown -R node:node /app
USER node

WORKDIR /app/apps/api-gateway

EXPOSE 3000

HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_GATEWAY_PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/src/main.js"]

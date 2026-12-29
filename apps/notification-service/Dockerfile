# ==============================================================================
# Notification Service - Independent Production Dockerfile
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

# Install exact lockfile-pinned dependencies for messaging-contracts and notification-service
RUN npm ci \
    --workspace=@event-saas/messaging-contracts \
    --workspace=@event-saas/notification-service \
    --include-workspace-root

# Copy shared messaging contracts and notification-service sources only
COPY packages/messaging-contracts/ packages/messaging-contracts/
COPY apps/notification-service/ apps/notification-service/

# Build shared messaging contracts first, then generate Prisma 7 client and compile Notification
RUN npm --workspace=@event-saas/messaging-contracts run build && \
    npm --workspace=@event-saas/notification-service run prisma:generate && \
    npm --workspace=@event-saas/notification-service run build

# ------------------------------------------------------------------------------
# Runtime Stage
# ------------------------------------------------------------------------------
FROM node:26-bookworm-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV NOTIFICATION_PORT=3005

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Copy workspace manifests, node_modules, shared contracts runtime output, and Notification build output
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/messaging-contracts/package.json ./packages/messaging-contracts/package.json
COPY --from=builder /app/packages/messaging-contracts/dist ./packages/messaging-contracts/dist
COPY --from=builder /app/apps/notification-service/package.json ./apps/notification-service/package.json
COPY --from=builder /app/apps/notification-service/prisma.config.ts ./apps/notification-service/prisma.config.ts
COPY --from=builder /app/apps/notification-service/prisma ./apps/notification-service/prisma
COPY --from=builder /app/apps/notification-service/dist ./apps/notification-service/dist

RUN chown -R node:node /app
USER node

WORKDIR /app/apps/notification-service

EXPOSE 3005

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.NOTIFICATION_PORT || 3005) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Safely construct NOTIFICATION_DATABASE_URL (URL-encoding credentials) when not explicitly set,
# run production Prisma migrations, then start the HTTP server.
CMD ["node", "--input-type=module", "-e", "import { spawn } from 'node:child_process'; const env = { ...process.env }; if (!env.NOTIFICATION_DATABASE_URL && env.NOTIFICATION_POSTGRES_HOST && env.NOTIFICATION_POSTGRES_USER && env.NOTIFICATION_POSTGRES_PASSWORD && env.NOTIFICATION_POSTGRES_DB) { const u = encodeURIComponent(env.NOTIFICATION_POSTGRES_USER); const p = encodeURIComponent(env.NOTIFICATION_POSTGRES_PASSWORD); const h = env.NOTIFICATION_POSTGRES_HOST; const port = env.NOTIFICATION_POSTGRES_PORT || '5432'; const db = encodeURIComponent(env.NOTIFICATION_POSTGRES_DB); env.NOTIFICATION_DATABASE_URL = `postgresql://${u}:${p}@${h}:${port}/${db}?schema=public`; } const m = spawn('npm', ['run', 'prisma:migrate:deploy'], { stdio: 'inherit', env }); m.on('exit', (code) => { if (code !== 0) process.exit(code ?? 1); const s = spawn('node', ['dist/src/main.js'], { stdio: 'inherit', env }); s.on('exit', (c) => process.exit(c ?? 0)); for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => s.kill(sig)); });"]

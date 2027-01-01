# ==============================================================================
# Event Management Service - Independent Production Dockerfile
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

# Install exact lockfile-pinned dependencies (including local Prisma 7 CLI)
RUN npm ci --workspace=@event-saas/event-management-service --include-workspace-root

# Copy event-management-service sources only (never other services)
COPY apps/event-management-service/ apps/event-management-service/

# Generate Prisma 7 Client using local lockfile-pinned CLI and compile TypeScript
RUN npm --workspace=@event-saas/event-management-service run prisma:generate && \
    npm --workspace=@event-saas/event-management-service run build

# ------------------------------------------------------------------------------
# Runtime Stage
# ------------------------------------------------------------------------------
FROM node:26-bookworm-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV EVENT_MANAGEMENT_PORT=3002
ENV EVENT_POSTERS_DIR=/app/storage/event-posters

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    mkdir -p /app/storage/event-posters

# Copy workspace manifests and node_modules with lockfile-pinned Prisma CLI for migrate deploy
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/event-management-service/package.json ./apps/event-management-service/package.json
COPY --from=builder /app/apps/event-management-service/prisma.config.ts ./apps/event-management-service/prisma.config.ts
COPY --from=builder /app/apps/event-management-service/prisma ./apps/event-management-service/prisma
COPY --from=builder /app/apps/event-management-service/dist ./apps/event-management-service/dist

RUN chown -R node:node /app
USER node

WORKDIR /app/apps/event-management-service

EXPOSE 3002

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.EVENT_MANAGEMENT_PORT || 3002) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Build EVENT_DATABASE_URL safely with URL-encoded credentials when not explicitly provided,
# run production migrations, then start the HTTP server.
CMD ["node", "--input-type=module", "-e", "import { spawn } from 'node:child_process'; const env = { ...process.env }; if (!env.EVENT_DATABASE_URL && env.EVENT_POSTGRES_HOST && env.EVENT_POSTGRES_USER && env.EVENT_POSTGRES_PASSWORD && env.EVENT_POSTGRES_DB) { const u = encodeURIComponent(env.EVENT_POSTGRES_USER); const p = encodeURIComponent(env.EVENT_POSTGRES_PASSWORD); const h = env.EVENT_POSTGRES_HOST; const port = env.EVENT_POSTGRES_PORT || '5432'; const db = encodeURIComponent(env.EVENT_POSTGRES_DB); env.EVENT_DATABASE_URL = `postgresql://${u}:${p}@${h}:${port}/${db}?schema=public`; } const m = spawn('npm', ['run', 'prisma:migrate:deploy'], { stdio: 'inherit', env }); m.on('exit', (code) => { if (code !== 0) process.exit(code ?? 1); const s = spawn('node', ['dist/src/main.js'], { stdio: 'inherit', env }); s.on('exit', (c) => process.exit(c ?? 0)); for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => s.kill(sig)); });"]

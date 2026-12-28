# ==============================================================================
# Identity & Tenant Service - Independent Production Dockerfile
# Base image: Node.js 26 LTS (Debian Bookworm Slim for native Argon2id support)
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

# Install exact lockfile-pinned dependencies for Identity workspace only (including local Prisma 7 CLI)
RUN npm ci --workspace=@event-saas/identity-service --workspace=@event-saas/messaging-contracts --include-workspace-root

# Copy contracts & identity-service sources only (never other services)
COPY packages/messaging-contracts/ packages/messaging-contracts/
COPY apps/identity-service/ apps/identity-service/

# Generate Prisma 7 Client using local lockfile-pinned CLI and compile TypeScript
RUN npm --workspace=@event-saas/identity-service run prisma:generate && \
    npm --workspace=@event-saas/identity-service run build

# ------------------------------------------------------------------------------
# Runtime Stage
# ------------------------------------------------------------------------------
FROM node:26-bookworm-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV IDENTITY_PORT=3001

# Install OpenSSL/ca-certificates only if needed; keep image minimal
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Copy workspace manifests and node_modules with lockfile-pinned Prisma CLI for migrate deploy
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/identity-service/package.json ./apps/identity-service/package.json
COPY --from=builder /app/apps/identity-service/prisma.config.ts ./apps/identity-service/prisma.config.ts
COPY --from=builder /app/apps/identity-service/prisma ./apps/identity-service/prisma
COPY --from=builder /app/apps/identity-service/dist ./apps/identity-service/dist

RUN chown -R node:node /app
USER node

WORKDIR /app/apps/identity-service

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.IDENTITY_PORT || 3001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Build IDENTITY_DATABASE_URL safely with URL-encoded credentials when not explicitly provided,
# run production migrations, then start the HTTP server.
CMD ["node", "--input-type=module", "-e", "import { spawn } from 'node:child_process'; const env = { ...process.env }; if (!env.IDENTITY_DATABASE_URL && env.POSTGRES_HOST && env.POSTGRES_USER && env.POSTGRES_PASSWORD && env.POSTGRES_DB) { const u = encodeURIComponent(env.POSTGRES_USER); const p = encodeURIComponent(env.POSTGRES_PASSWORD); const h = env.POSTGRES_HOST; const port = env.POSTGRES_PORT || '5432'; const db = encodeURIComponent(env.POSTGRES_DB); env.IDENTITY_DATABASE_URL = `postgresql://${u}:${p}@${h}:${port}/${db}?schema=public`; } const m = spawn('npm', ['run', 'prisma:migrate:deploy'], { stdio: 'inherit', env }); m.on('exit', (code) => { if (code !== 0) process.exit(code ?? 1); const s = spawn('node', ['dist/src/main.js'], { stdio: 'inherit', env }); s.on('exit', (c) => process.exit(c ?? 0)); for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => s.kill(sig)); });"]

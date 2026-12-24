# ==============================================================================
# Identity & Tenant Service - Independent Production Dockerfile
# Base image: Node.js 26 LTS (Debian Bookworm Slim for native Argon2id support)
# Build context: monorepo root
# ==============================================================================

FROM node:26-bookworm-slim AS builder

WORKDIR /app

# Copy workspace manifests first for deterministic dependency caching
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/messaging-contracts/package.json packages/messaging-contracts/
COPY apps/identity-service/package.json apps/identity-service/

# Install exact lockfile-pinned dependencies (including local Prisma 7 CLI)
RUN npm ci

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

# Run production migrations with local pinned Prisma CLI, then start the HTTP server
CMD ["sh", "-c", "npm run prisma:migrate:deploy && node dist/src/main.js"]

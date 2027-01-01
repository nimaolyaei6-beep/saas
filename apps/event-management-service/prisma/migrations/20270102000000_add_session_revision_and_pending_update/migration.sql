-- Additive migration: add monotonic session revision fencing and durable pending UPDATE payload.
-- Does not modify existing tables destructively or alter existing migrations.
ALTER TABLE "sessions"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "pending_update_payload" JSONB;

ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_revision_positive_check" CHECK ("revision" >= 1);

-- Additive non-destructive migration for durable cross-service Ticketing lifecycle coordination.
-- Preserves all 5 business tables (venues, seats, events, time_slots, sessions).
-- Does NOT add any new tables or modify domain status enums.

ALTER TABLE "events"
  ADD COLUMN "pending_operation" VARCHAR(32),
  ADD COLUMN "pending_operation_at" TIMESTAMPTZ(6),
  ADD COLUMN "pending_operation_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pending_operation_next_retry_at" TIMESTAMPTZ(6),
  ADD COLUMN "pending_operation_last_error" TEXT;

ALTER TABLE "events"
  ADD CONSTRAINT "events_pending_operation_check"
    CHECK ("pending_operation" IS NULL OR "pending_operation" IN ('PUBLISH', 'CANCEL')),
  ADD CONSTRAINT "events_pending_operation_attempts_check"
    CHECK ("pending_operation_attempts" >= 0);

CREATE INDEX "events_pending_operation_idx"
  ON "events" ("pending_operation", "pending_operation_next_retry_at")
  WHERE "pending_operation" IS NOT NULL;

ALTER TABLE "sessions"
  ADD COLUMN "pending_operation" VARCHAR(32),
  ADD COLUMN "pending_operation_at" TIMESTAMPTZ(6),
  ADD COLUMN "pending_operation_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pending_operation_next_retry_at" TIMESTAMPTZ(6),
  ADD COLUMN "pending_operation_last_error" TEXT;

ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_pending_operation_check"
    CHECK (
      "pending_operation" IS NULL OR
      "pending_operation" IN ('INIT_INVENTORY', 'CANCEL', 'COMPLETE')
    ),
  ADD CONSTRAINT "sessions_pending_operation_attempts_check"
    CHECK ("pending_operation_attempts" >= 0);

CREATE INDEX "sessions_pending_operation_idx"
  ON "sessions" ("pending_operation", "pending_operation_next_retry_at")
  WHERE "pending_operation" IS NOT NULL;

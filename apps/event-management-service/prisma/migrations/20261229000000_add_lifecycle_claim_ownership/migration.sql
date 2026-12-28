-- Additive migration: add fenced claim ownership metadata to events and sessions
-- Preserves exact 5-table Event Management schema.
ALTER TABLE "events"
  ADD COLUMN "pending_operation_claim_token" UUID,
  ADD COLUMN "pending_operation_lease_expires_at" TIMESTAMPTZ(6);

ALTER TABLE "sessions"
  ADD COLUMN "pending_operation_claim_token" UUID,
  ADD COLUMN "pending_operation_lease_expires_at" TIMESTAMPTZ(6);

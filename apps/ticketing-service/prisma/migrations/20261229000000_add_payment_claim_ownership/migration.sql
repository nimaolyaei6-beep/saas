-- Additive migration: add fenced claim ownership metadata to payments
-- Preserves exact 4-table Ticketing schema (no separate Outbox table).
ALTER TABLE "payments"
  ADD COLUMN "order_paid_claim_token" UUID,
  ADD COLUMN "order_paid_claim_expires_at" TIMESTAMPTZ(6);

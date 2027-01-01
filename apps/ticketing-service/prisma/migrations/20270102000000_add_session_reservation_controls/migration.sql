-- Additive migration: add durable per-session reservation gate and accepted revision fencing table.
-- Safely backfills existing sessions from session_seats with accepted_revision = 1.
CREATE TABLE "session_reservation_controls" (
  "session_id" UUID NOT NULL,
  "accepted_revision" INTEGER NOT NULL DEFAULT 1,
  "active_gate_operation_id" UUID,
  "active_gate_fencing_token" INTEGER,
  "active_gate_acquired_at" TIMESTAMPTZ(6),
  "last_synced_operation_id" UUID,
  "last_released_operation_id" UUID,
  "last_released_fencing_token" INTEGER,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "session_reservation_controls_pkey" PRIMARY KEY ("session_id"),
  CONSTRAINT "src_accepted_revision_positive_check" CHECK ("accepted_revision" >= 1),
  CONSTRAINT "src_active_gate_pair_check" CHECK (
    ("active_gate_operation_id" IS NULL) = ("active_gate_fencing_token" IS NULL)
  ),
  CONSTRAINT "src_active_gate_token_positive_check" CHECK (
    "active_gate_fencing_token" IS NULL OR "active_gate_fencing_token" >= 1
  ),
  CONSTRAINT "src_last_released_pair_check" CHECK (
    ("last_released_operation_id" IS NULL) = ("last_released_fencing_token" IS NULL)
  ),
  CONSTRAINT "src_last_released_token_positive_check" CHECK (
    "last_released_fencing_token" IS NULL OR "last_released_fencing_token" >= 1
  )
);

-- Safe idempotent backfill for all existing sessions that already have seat inventory.
INSERT INTO "session_reservation_controls" ("session_id", "accepted_revision", "created_at", "updated_at")
SELECT DISTINCT "session_id", 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "session_seats"
ON CONFLICT ("session_id") DO NOTHING;

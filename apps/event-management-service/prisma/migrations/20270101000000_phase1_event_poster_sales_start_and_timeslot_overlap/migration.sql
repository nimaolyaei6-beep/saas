-- Phase 1 migration:
-- 1. Add optional poster_key and sales_start_at columns to events.
-- 2. Replace partial active-only time_slots overlap exclusion constraint with an
--    unconditional exclusion constraint across both active and inactive slots.

ALTER TABLE "events"
  ADD COLUMN "poster_key" VARCHAR(128),
  ADD COLUMN "sales_start_at" TIMESTAMPTZ(6);

ALTER TABLE "time_slots"
  DROP CONSTRAINT IF EXISTS "time_slots_no_active_overlap_excl";

ALTER TABLE "time_slots"
  ADD CONSTRAINT "time_slots_no_overlap_excl"
  EXCLUDE USING gist (
    int4range(
      (EXTRACT(EPOCH FROM "starts_at"))::integer,
      (EXTRACT(EPOCH FROM "ends_at"))::integer,
      '[)'
    ) WITH &&
  );

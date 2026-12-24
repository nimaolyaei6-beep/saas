-- ==============================================================================
-- Event Management Service - Initial Schema Migration (Phase 2)
-- Dedicated database: event_db (zero cross-service foreign keys)
-- Exactly 5 business tables: venues, seats, events, time_slots, sessions
-- ==============================================================================

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CANCELLED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('SCHEDULED', 'CANCELLED', 'COMPLETED');

-- CreateTable
CREATE TABLE "venues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID,
    "is_catalog" BOOLEAN NOT NULL DEFAULT false,
    "name" VARCHAR(150) NOT NULL,
    "city" VARCHAR(100) NOT NULL,
    "address" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "venues_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "venues_catalog_tenant_consistency_check" CHECK (
        ("is_catalog" = true AND "tenant_id" IS NULL)
        OR ("is_catalog" = false AND "tenant_id" IS NOT NULL)
    ),
    CONSTRAINT "venues_non_empty_text_check" CHECK (
        btrim("name") <> '' AND btrim("city") <> '' AND btrim("address") <> ''
    )
);

-- CreateTable
CREATE TABLE "seats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "venue_id" UUID NOT NULL,
    "row_label" VARCHAR(20) NOT NULL,
    "seat_number" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seats_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seats_seat_number_positive_check" CHECK ("seat_number" > 0),
    CONSTRAINT "seats_row_label_non_empty_check" CHECK (btrim("row_label") <> '')
);

-- CreateTable
CREATE TABLE "events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "category" VARCHAR(50) NOT NULL,
    "status" "EventStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "events_title_category_non_empty_check" CHECK (
        btrim("title") <> '' AND btrim("category") <> ''
    )
);

-- CreateTable
CREATE TABLE "time_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "starts_at" TIME(0) NOT NULL,
    "ends_at" TIME(0) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "time_slots_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "time_slots_valid_range_check" CHECK ("starts_at" < "ends_at"),
    CONSTRAINT "time_slots_no_active_overlap_excl" EXCLUDE USING gist (
        int4range(
            EXTRACT(EPOCH FROM "starts_at")::int,
            EXTRACT(EPOCH FROM "ends_at")::int,
            '[)'
        ) WITH &&
    ) WHERE ("is_active" = true)
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "time_slot_id" UUID NOT NULL,
    "session_date" DATE NOT NULL,
    "ticket_price" BIGINT NOT NULL,
    "status" "SessionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sessions_ticket_price_non_negative_check" CHECK ("ticket_price" >= 0)
);

-- CreateIndex
CREATE INDEX "venues_tenant_id_idx" ON "venues"("tenant_id");
CREATE INDEX "venues_catalog_active_idx" ON "venues"("is_catalog", "is_active");
CREATE INDEX "venues_catalog_city_idx" ON "venues"("is_catalog", "is_active", "city");

-- CreateIndex
CREATE UNIQUE INDEX "seats_venue_row_number_key" ON "seats"("venue_id", "row_label", "seat_number");
CREATE INDEX "seats_venue_id_idx" ON "seats"("venue_id");

-- CreateIndex
CREATE INDEX "events_tenant_id_idx" ON "events"("tenant_id");
CREATE INDEX "events_tenant_status_idx" ON "events"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "time_slots_starts_at_ends_at_key" ON "time_slots"("starts_at", "ends_at");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_event_date_slot_key" ON "sessions"("event_id", "session_date", "time_slot_id");
CREATE UNIQUE INDEX "sessions_venue_date_slot_key" ON "sessions"("venue_id", "session_date", "time_slot_id");
CREATE INDEX "sessions_event_id_idx" ON "sessions"("event_id");
CREATE INDEX "sessions_venue_id_idx" ON "sessions"("venue_id");
CREATE INDEX "sessions_time_slot_id_idx" ON "sessions"("time_slot_id");
CREATE INDEX "sessions_venue_status_idx" ON "sessions"("venue_id", "status");

-- AddForeignKey
ALTER TABLE "seats"
    ADD CONSTRAINT "seats_venue_id_fkey"
    FOREIGN KEY ("venue_id") REFERENCES "venues"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sessions"
    ADD CONSTRAINT "sessions_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "events"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sessions"
    ADD CONSTRAINT "sessions_venue_id_fkey"
    FOREIGN KEY ("venue_id") REFERENCES "venues"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sessions"
    ADD CONSTRAINT "sessions_time_slot_id_fkey"
    FOREIGN KEY ("time_slot_id") REFERENCES "time_slots"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Idempotent seed of the four predefined daily system TimeSlots
INSERT INTO "time_slots" ("id", "starts_at", "ends_at", "is_active", "created_at", "updated_at")
VALUES
    (gen_random_uuid(), TIME '14:00:00', TIME '16:00:00', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid(), TIME '16:00:00', TIME '18:00:00', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid(), TIME '18:00:00', TIME '20:00:00', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid(), TIME '20:00:00', TIME '22:00:00', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("starts_at", "ends_at") DO NOTHING;

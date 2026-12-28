-- Audience & Marketing Service initial schema.
-- Contains EXACTLY six business tables:
--   1. audience_profiles
--   2. purchase_history
--   3. segments
--   4. campaigns
--   5. campaign_recipients (includes Audience-side outbox and inbound result idempotency fields)
--   6. waitlist_entries

CREATE TYPE "CampaignChannel" AS ENUM ('IN_APP', 'SMS_MOCK');
CREATE TYPE "CampaignStatus" AS ENUM ('PROCESSING', 'COMPLETED', 'COMPLETED_WITH_ERRORS');
CREATE TYPE "CampaignRecipientStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');
CREATE TYPE "WaitlistStatus" AS ENUM ('ACTIVE', 'CANCELLED');

CREATE TABLE "audience_profiles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "first_purchase_at" TIMESTAMPTZ(6) NOT NULL,
    "last_purchase_at" TIMESTAMPTZ(6) NOT NULL,
    "purchase_count" INTEGER NOT NULL,
    "total_spent" NUMERIC(38, 0) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audience_profiles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "audience_profiles_purchase_count_check" CHECK ("purchase_count" >= 1),
    CONSTRAINT "audience_profiles_total_spent_check" CHECK ("total_spent" >= 0),
    CONSTRAINT "audience_profiles_purchase_order_check" CHECK ("last_purchase_at" >= "first_purchase_at")
);

CREATE TABLE "purchase_history" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "event_category" VARCHAR(50) NOT NULL,
    "event_title" VARCHAR(255) NOT NULL,
    "amount" NUMERIC(20, 0) NOT NULL,
    "purchased_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_history_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "purchase_history_amount_check" CHECK ("amount" >= 0)
);

CREATE TABLE "segments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" TEXT,
    "rules_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "segments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "campaigns" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "segment_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "message" TEXT NOT NULL,
    "channel" "CampaignChannel" NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'PROCESSING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "campaign_recipients" (
    "campaign_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "CampaignRecipientStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "request_message_id" UUID NOT NULL,
    "request_published_at" TIMESTAMPTZ(6),
    "request_publish_attempts" INTEGER NOT NULL DEFAULT 0,
    "request_next_publish_at" TIMESTAMPTZ(6),
    "request_last_publish_error" TEXT,
    "request_claim_token" UUID,
    "request_claim_expires_at" TIMESTAMPTZ(6),
    "result_message_id" UUID,
    "result_received_at" TIMESTAMPTZ(6),

    CONSTRAINT "campaign_recipients_pkey" PRIMARY KEY ("campaign_id", "user_id"),
    CONSTRAINT "campaign_recipients_publish_attempts_check" CHECK ("request_publish_attempts" >= 0)
);

CREATE TABLE "waitlist_entries" (
    "session_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "status" "WaitlistStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waitlist_entries_pkey" PRIMARY KEY ("session_id", "user_id")
);

-- Unique constraints
CREATE UNIQUE INDEX "audience_profiles_tenant_user_key" ON "audience_profiles"("tenant_id", "user_id");
CREATE UNIQUE INDEX "purchase_history_order_id_key" ON "purchase_history"("order_id");
CREATE UNIQUE INDEX "segments_tenant_name_key" ON "segments"("tenant_id", "name");
CREATE UNIQUE INDEX "campaign_recipients_request_message_id_key" ON "campaign_recipients"("request_message_id");
CREATE UNIQUE INDEX "campaign_recipients_result_message_id_key" ON "campaign_recipients"("result_message_id");

-- Query and performance indexes
CREATE INDEX "audience_profiles_tenant_last_purchase_idx" ON "audience_profiles"("tenant_id", "last_purchase_at" DESC);
CREATE INDEX "audience_profiles_tenant_total_spent_idx" ON "audience_profiles"("tenant_id", "total_spent" DESC);
CREATE INDEX "audience_profiles_tenant_purchase_count_idx" ON "audience_profiles"("tenant_id", "purchase_count" DESC);

CREATE INDEX "purchase_history_tenant_user_purchased_idx" ON "purchase_history"("tenant_id", "user_id", "purchased_at" DESC);
CREATE INDEX "purchase_history_tenant_category_user_idx" ON "purchase_history"("tenant_id", "event_category", "user_id");

CREATE INDEX "segments_tenant_created_at_idx" ON "segments"("tenant_id", "created_at" DESC);

CREATE INDEX "campaigns_tenant_started_at_idx" ON "campaigns"("tenant_id", "started_at");
CREATE INDEX "campaigns_tenant_created_at_idx" ON "campaigns"("tenant_id", "created_at" DESC);
CREATE INDEX "campaigns_segment_id_idx" ON "campaigns"("segment_id");

CREATE INDEX "campaign_recipients_outbox_pending_idx"
    ON "campaign_recipients"("request_next_publish_at", "created_at")
    WHERE "request_published_at" IS NULL;
CREATE INDEX "campaign_recipients_campaign_status_idx" ON "campaign_recipients"("campaign_id", "status");

CREATE INDEX "waitlist_entries_tenant_session_status_idx" ON "waitlist_entries"("tenant_id", "session_id", "status", "created_at");
CREATE INDEX "waitlist_entries_user_status_idx" ON "waitlist_entries"("user_id", "status");

-- Intra-service foreign keys only (no cross-database foreign keys)
ALTER TABLE "campaigns"
    ADD CONSTRAINT "campaigns_segment_id_fkey"
    FOREIGN KEY ("segment_id") REFERENCES "segments"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "campaign_recipients"
    ADD CONSTRAINT "campaign_recipients_campaign_id_fkey"
    FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

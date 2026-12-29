-- Notification Service initial schema.
-- Contains EXACTLY two application tables:
--   1. notifications
--   2. delivery_attempts
-- No Inbox, Outbox, Idempotency, EventLog, or other third application table is created.

CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'SMS_MOCK');
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');
CREATE TYPE "DeliveryAttemptStatus" AS ENUM ('SUCCESS', 'FAILED');

CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "recipient_user_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "message" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "status" "NotificationStatus" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(6),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notifications_title_non_empty_check" CHECK (char_length(btrim("title")) > 0),
    CONSTRAINT "notifications_message_non_empty_check" CHECK (char_length(btrim("message")) > 0),
    CONSTRAINT "notifications_sms_mock_unread_check" CHECK ("channel" <> 'SMS_MOCK' OR "read_at" IS NULL)
);

CREATE TABLE "delivery_attempts" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "status" "DeliveryAttemptStatus" NOT NULL,
    "attempted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "result_message" TEXT NOT NULL,

    CONSTRAINT "delivery_attempts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "delivery_attempts_result_message_non_empty_check" CHECK (char_length(btrim("result_message")) > 0)
);

-- Indexes (NO unique constraint on delivery_attempts.notification_id)
CREATE INDEX "notifications_recipient_channel_created_idx"
    ON "notifications"("recipient_user_id", "channel", "created_at" DESC);
CREATE INDEX "notifications_tenant_created_idx"
    ON "notifications"("tenant_id", "created_at" DESC);
CREATE INDEX "delivery_attempts_notification_attempted_idx"
    ON "delivery_attempts"("notification_id", "attempted_at" ASC);

-- Intra-service foreign key only (no cross-database foreign keys)
ALTER TABLE "delivery_attempts"
    ADD CONSTRAINT "delivery_attempts_notification_id_fkey"
    FOREIGN KEY ("notification_id") REFERENCES "notifications"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

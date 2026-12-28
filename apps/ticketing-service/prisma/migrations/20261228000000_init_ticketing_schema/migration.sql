-- ==============================================================================
-- Ticketing Service - Initial Schema Migration
-- Dedicated database: ticketing_db (zero cross-service foreign keys)
-- Exactly 4 business tables: session_seats, orders, order_items, payments
-- No HELD/BLOCKED statuses, no reserved_by_user_id, no 5th Outbox table.
-- ==============================================================================

-- CreateEnum
CREATE TYPE "SessionSeatStatus" AS ENUM ('AVAILABLE', 'RESERVED', 'SOLD');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING_PAYMENT', 'PAID', 'PAYMENT_FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "event_title" VARCHAR(200) NOT NULL,
    "event_category" VARCHAR(50) NOT NULL,
    "total_amount" BIGINT NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "orders_total_amount_non_negative_check" CHECK ("total_amount" >= 0),
    CONSTRAINT "orders_valid_expiry_check" CHECK ("expires_at" > "created_at"),
    CONSTRAINT "orders_event_text_non_empty_check" CHECK (
        btrim("event_title") <> '' AND btrim("event_category") <> ''
    )
);

-- CreateTable
CREATE TABLE "session_seats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "session_id" UUID NOT NULL,
    "seat_id" UUID NOT NULL,
    "row_label_snapshot" VARCHAR(20) NOT NULL,
    "seat_number_snapshot" INTEGER NOT NULL,
    "status" "SessionSeatStatus" NOT NULL DEFAULT 'AVAILABLE',
    "reserved_order_id" UUID,
    "reserved_until" TIMESTAMPTZ(6),
    "sales_closed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "session_seats_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "session_seats_seat_number_positive_check" CHECK ("seat_number_snapshot" > 0),
    CONSTRAINT "session_seats_row_label_non_empty_check" CHECK (btrim("row_label_snapshot") <> ''),
    CONSTRAINT "session_seats_reservation_consistency_check" CHECK (
        ("status" = 'RESERVED' AND "reserved_order_id" IS NOT NULL AND "reserved_until" IS NOT NULL)
        OR ("status" IN ('AVAILABLE', 'SOLD') AND "reserved_order_id" IS NULL AND "reserved_until" IS NULL)
    )
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "order_id" UUID NOT NULL,
    "session_seat_id" UUID NOT NULL,
    "unit_price" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_items_unit_price_non_negative_check" CHECK ("unit_price" >= 0)
);

-- CreateTable (payments.order_id is intentionally NOT unique)
CREATE TABLE "payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "order_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "transaction_ref" VARCHAR(120),
    "failure_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paid_at" TIMESTAMPTZ(6),
    "order_paid_message_id" UUID,
    "order_paid_published_at" TIMESTAMPTZ(6),
    "order_paid_publish_attempts" INTEGER NOT NULL DEFAULT 0,
    "order_paid_next_publish_at" TIMESTAMPTZ(6),
    "order_paid_last_error" TEXT,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payments_amount_non_negative_check" CHECK ("amount" >= 0),
    CONSTRAINT "payments_publish_attempts_non_negative_check" CHECK ("order_paid_publish_attempts" >= 0),
    CONSTRAINT "payments_success_outbox_consistency_check" CHECK (
        "status" <> 'SUCCESS'
        OR ("paid_at" IS NOT NULL AND "order_paid_message_id" IS NOT NULL)
    )
);

-- CreateIndex (session_seats)
CREATE UNIQUE INDEX "session_seats_session_seat_key" ON "session_seats"("session_id", "seat_id");
CREATE INDEX "session_seats_session_id_idx" ON "session_seats"("session_id");
CREATE INDEX "session_seats_session_status_idx" ON "session_seats"("session_id", "status");
CREATE INDEX "session_seats_session_closed_idx" ON "session_seats"("session_id", "sales_closed");
CREATE INDEX "session_seats_reserved_order_id_idx" ON "session_seats"("reserved_order_id");
CREATE INDEX "session_seats_status_reserved_until_idx" ON "session_seats"("status", "reserved_until");

-- CreateIndex (orders)
CREATE INDEX "orders_user_created_at_idx" ON "orders"("user_id", "created_at");
CREATE INDEX "orders_tenant_created_at_idx" ON "orders"("tenant_id", "created_at");
CREATE INDEX "orders_session_status_idx" ON "orders"("session_id", "status");
CREATE INDEX "orders_status_expires_at_idx" ON "orders"("status", "expires_at");

-- CreateIndex (order_items)
CREATE UNIQUE INDEX "order_items_order_session_seat_key" ON "order_items"("order_id", "session_seat_id");
CREATE INDEX "order_items_order_id_idx" ON "order_items"("order_id");
CREATE INDEX "order_items_session_seat_id_idx" ON "order_items"("session_seat_id");

-- CreateIndex (payments — note: order_id is intentionally NOT unique)
CREATE UNIQUE INDEX "payments_transaction_ref_key" ON "payments"("transaction_ref");
CREATE UNIQUE INDEX "payments_order_paid_message_id_key" ON "payments"("order_paid_message_id");
CREATE INDEX "payments_order_id_idx" ON "payments"("order_id");
CREATE INDEX "payments_outbox_pending_idx" ON "payments"("status", "order_paid_published_at", "order_paid_next_publish_at");

-- AddForeignKey (local ticketing_db foreign keys only)
ALTER TABLE "session_seats"
    ADD CONSTRAINT "session_seats_reserved_order_id_fkey"
    FOREIGN KEY ("reserved_order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "order_items"
    ADD CONSTRAINT "order_items_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "order_items"
    ADD CONSTRAINT "order_items_session_seat_id_fkey"
    FOREIGN KEY ("session_seat_id") REFERENCES "session_seats"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payments"
    ADD CONSTRAINT "payments_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

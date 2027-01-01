-- Add nullable venue city snapshot on orders and analytics indexes (non-destructive)
ALTER TABLE "orders" ADD COLUMN "venue_city_snapshot" VARCHAR(100);

CREATE INDEX "orders_tenant_city_idx" ON "orders"("tenant_id", "venue_city_snapshot");
CREATE INDEX "orders_tenant_event_idx" ON "orders"("tenant_id", "event_id");
CREATE INDEX "payments_status_paid_at_idx" ON "payments"("status", "paid_at");

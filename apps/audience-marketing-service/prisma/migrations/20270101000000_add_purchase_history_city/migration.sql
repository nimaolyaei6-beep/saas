-- Add nullable city column on purchase_history and supporting indexes (non-destructive)
ALTER TABLE "purchase_history" ADD COLUMN "city" VARCHAR(100);

CREATE INDEX "purchase_history_tenant_city_user_idx" ON "purchase_history"("tenant_id", "city", "user_id");
CREATE INDEX "purchase_history_tenant_purchased_at_idx" ON "purchase_history"("tenant_id", "purchased_at" DESC);

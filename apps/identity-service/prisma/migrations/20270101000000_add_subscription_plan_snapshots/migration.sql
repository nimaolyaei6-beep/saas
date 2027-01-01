-- Non-destructive migration: add plan snapshot columns to subscriptions,
-- backfill existing rows from plans, then enforce NOT NULL and non-negative CHECK constraints.

ALTER TABLE "subscriptions"
  ADD COLUMN "plan_name_at_purchase" VARCHAR(100),
  ADD COLUMN "max_active_events_at_purchase" INTEGER,
  ADD COLUMN "max_campaigns_per_month_at_purchase" INTEGER;

UPDATE "subscriptions" AS s
SET
  "plan_name_at_purchase" = p."name",
  "max_active_events_at_purchase" = p."max_active_events",
  "max_campaigns_per_month_at_purchase" = p."max_campaigns_per_month"
FROM "plans" AS p
WHERE p."id" = s."plan_id";

ALTER TABLE "subscriptions"
  ALTER COLUMN "plan_name_at_purchase" SET NOT NULL,
  ALTER COLUMN "max_active_events_at_purchase" SET NOT NULL,
  ALTER COLUMN "max_campaigns_per_month_at_purchase" SET NOT NULL;

ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_max_active_events_nonnegative"
    CHECK ("max_active_events_at_purchase" >= 0),
  ADD CONSTRAINT "subscriptions_max_campaigns_nonnegative"
    CHECK ("max_campaigns_per_month_at_purchase" >= 0);

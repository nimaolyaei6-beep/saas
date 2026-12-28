import type { Prisma } from '../../../generated/prisma/client.js';

/**
 * Deterministic advisory lock namespace for Audience campaign quota locks.
 * Keyed per Tenant + UTC calendar month (YYYY-MM).
 */
export const CAMPAIGN_QUOTA_LOCK_NAMESPACE = 41;

/**
 * Deterministic advisory lock namespace for Audience campaign status reconciliation.
 */
export const CAMPAIGN_STATUS_LOCK_NAMESPACE = 42;

export async function acquireCampaignQuotaLock(
  tx: Prisma.TransactionClient,
  tenantId: string,
  utcMonthKey: string,
): Promise<void> {
  const lockKey = `${tenantId}:${utcMonthKey}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, ${CAMPAIGN_QUOTA_LOCK_NAMESPACE}))::text AS locked`;
}

export async function acquireCampaignStatusLock(
  tx: Prisma.TransactionClient,
  campaignId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${campaignId}, ${CAMPAIGN_STATUS_LOCK_NAMESPACE}))::text AS locked`;
}

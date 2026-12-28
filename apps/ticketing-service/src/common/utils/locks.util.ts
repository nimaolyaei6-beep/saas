import type { Prisma } from '../../../generated/prisma/client.js';

/**
 * Deterministic advisory lock namespace for Ticketing Session locks.
 */
export const SESSION_ADVISORY_LOCK_NAMESPACE = 2;

export function sortUniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}

/**
 * Acquires transaction-scoped PostgreSQL advisory locks for one or more Sessions
 * in strict sorted UUID order to prevent deadlocks across reservation, payment,
 * expiration, sales closure, inventory sync, and retirement operations.
 */
export async function acquireSessionAdvisoryLocks(
  tx: Prisma.TransactionClient,
  sessionIds: readonly string[],
): Promise<string[]> {
  const ordered = sortUniqueIds(sessionIds);
  for (const sessionId of ordered) {
    // Cast void to text for reliable handling under @prisma/adapter-pg.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${sessionId}, ${SESSION_ADVISORY_LOCK_NAMESPACE}))::text AS locked`;
  }
  return ordered;
}

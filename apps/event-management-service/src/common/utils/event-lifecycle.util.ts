import type { EventStatus, SessionStatus } from '../../../generated/prisma/client.js';

/**
 * Single authoritative aggregation rule for deriving a parent Event's status
 * from the persisted statuses of all Sessions belonging to that Event:
 *
 * - If at least one Session remains SCHEDULED -> PUBLISHED
 * - If no Session remains SCHEDULED and all Sessions are CANCELLED -> CANCELLED
 * - If no Session remains SCHEDULED and at least one Session is COMPLETED -> COMPLETED
 * - If the Event has no Sessions (e.g. cancelling a DRAFT with no sessions) -> CANCELLED
 *
 * Never mutates individual Session records.
 */
export function computeEventAggregateStatus(
  sessionStatuses: readonly SessionStatus[],
): EventStatus {
  if (sessionStatuses.length === 0) {
    return 'CANCELLED';
  }
  if (sessionStatuses.some((status) => status === 'SCHEDULED')) {
    return 'PUBLISHED';
  }
  if (sessionStatuses.some((status) => status === 'COMPLETED')) {
    return 'COMPLETED';
  }
  return 'CANCELLED';
}

/**
 * Sorts and deduplicates UUIDs so multi-row SELECT ... FOR UPDATE locks are
 * always acquired in a deterministic order to prevent deadlocks.
 */
export function sortUniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}

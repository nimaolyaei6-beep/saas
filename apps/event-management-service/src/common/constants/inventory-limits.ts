/**
 * Shared inventory, batching, and JSON body limits aligned with Ticketing Service.
 *
 * Worst-case serialized JSON size calculations:
 * - Single SeatSnapshotDto:
 *     {"seatId":"<36-char uuid>","rowLabel":"<20 UTF-8 chars max=80B>","seatNumber":2147483647},
 *     ≈ 170 bytes worst case (~95 bytes typical ASCII).
 * - ReplaceSeatsDto (5,000 seats):
 *     5,000 * 170 B ≈ 0.85 MB worst case -> Event Management JSON body limit = 2mb (>2x headroom).
 * - Ticketing sync/close batch (<= 200 sessions AND <= 50,000 total seats):
 *     50,000 * 170 B + 200 * 60 B ≈ 8.51 MB worst case -> Ticketing JSON body limit = 10mb.
 */
export const MAX_SEATS_PER_SESSION = 5_000;
export const MAX_SESSIONS_PER_SYNC_BATCH = 200;
export const MAX_SESSIONS_PER_CLOSE_BATCH = 200;
export const MAX_TOTAL_SEATS_PER_BATCH = 50_000;
export const EVENT_JSON_BODY_LIMIT = '2mb';

export const EVENT_PENDING_OPERATIONS = ['PUBLISH', 'CANCEL'] as const;
export type EventPendingOperation = (typeof EVENT_PENDING_OPERATIONS)[number];

export const SESSION_PENDING_OPERATIONS = [
  'INIT_INVENTORY',
  'UPDATE',
  'CANCEL',
  'COMPLETE',
] as const;
export type SessionPendingOperation = (typeof SESSION_PENDING_OPERATIONS)[number];

export const LIFECYCLE_RECONCILE_INTERVAL_MS = 10_000;
export const LIFECYCLE_LEASE_SECONDS = 30;
export const LIFECYCLE_LEASE_RENEW_INTERVAL_MS = 10_000;
export const LIFECYCLE_BASE_BACKOFF_MS = 5_000;
export const LIFECYCLE_MAX_BACKOFF_MS = 300_000;

export function computeLifecycleBackoffMs(attemptCount: number): number {
  const safeAttempts = Math.max(0, Math.min(Math.trunc(attemptCount), 6));
  return Math.min(
    LIFECYCLE_BASE_BACKOFF_MS * 2 ** safeAttempts,
    LIFECYCLE_MAX_BACKOFF_MS,
  );
}

/**
 * Splits session payloads into deterministic batches that satisfy both the
 * per-batch session count limit and the per-batch total seat count limit.
 * Throws if any single session exceeds maxSeatsPerSession.
 */
export function batchBySessionAndSeatLimits<T extends { sessionId: string; seats?: readonly unknown[] }>(
  items: readonly T[],
  maxSessionsPerBatch: number,
  maxTotalSeatsPerBatch: number,
  maxSeatsPerSession: number,
): T[][] {
  if (items.length === 0) {
    return [];
  }

  const batches: T[][] = [];
  let currentBatch: T[] = [];
  let currentSeatCount = 0;

  for (const item of items) {
    const seatCount = item.seats?.length ?? 0;
    if (seatCount > maxSeatsPerSession) {
      throw new Error(
        `Session ${item.sessionId} has ${seatCount} seats, exceeding the maximum supported limit of ${maxSeatsPerSession} seats per session.`,
      );
    }

    const wouldExceedSessions = currentBatch.length >= maxSessionsPerBatch;
    const wouldExceedSeats =
      currentBatch.length > 0 && currentSeatCount + seatCount > maxTotalSeatsPerBatch;

    if (wouldExceedSessions || wouldExceedSeats) {
      batches.push(currentBatch);
      currentBatch = [];
      currentSeatCount = 0;
    }

    currentBatch.push(item);
    currentSeatCount += seatCount;
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  return batches;
}

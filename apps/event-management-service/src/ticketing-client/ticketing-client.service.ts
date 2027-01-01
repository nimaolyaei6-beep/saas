import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  MAX_SEATS_PER_SESSION,
  MAX_SESSIONS_PER_CLOSE_BATCH,
  MAX_SESSIONS_PER_SYNC_BATCH,
  MAX_TOTAL_SEATS_PER_BATCH,
  batchBySessionAndSeatLimits,
} from '../common/constants/inventory-limits.js';
import { AppException } from '../common/exceptions/app.exception.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { INTERNAL_SERVICE_KEY_HEADER } from '../identity-client/identity-client.service.js';

export interface TicketingSeatSnapshot {
  seatId: string;
  rowLabel: string;
  seatNumber: number;
}

export interface TicketingSessionInventoryPayload {
  sessionId: string;
  sessionRevision?: number;
  gateOperationId?: string;
  gateFencingToken?: number;
  seats: TicketingSeatSnapshot[];
}

export interface TicketingCloseSalesSessionPayload {
  sessionId: string;
  seats?: TicketingSeatSnapshot[];
}

export type SyncSessionInventoryStatus = 'SYNCED' | 'CLOSED_SKIPPED';

export interface SyncSessionInventoryItemResult {
  sessionId: string;
  status: SyncSessionInventoryStatus;
  inserted: number;
  updated: number;
  deleted: number;
  preserved: number;
}

export interface SyncSessionInventoryResult {
  sessions: SyncSessionInventoryItemResult[];
  batchCount: number;
}

export interface CloseSessionSalesResult {
  sessionIds: string[];
  closedSeatRows: number;
  tombstonesInserted: number;
  expiredOrders: number;
  releasedSeats: number;
  failedPendingPayments: number;
  batchCount: number;
}

export interface SessionInventorySummary {
  sessionId: string;
  totalSeats: number;
  soldSeats: number;
  activeReservedSeats: number;
  availableSeats: number;
}

export interface AcquireSessionUpdateGateResult {
  sessionId: string;
  operationId: string;
  fencingToken: number;
  acceptedRevision: number;
  acquired: boolean;
  alreadyHeld: boolean;
}

export interface SyncSessionAcceptedRevisionResult {
  sessionId: string;
  operationId: string;
  fencingToken: number;
  acceptedRevision: number;
  alreadySynced: boolean;
}

export interface ReleaseSessionUpdateGateResult {
  sessionId: string;
  operationId: string;
  fencingToken: number;
  acceptedRevision: number;
  released: boolean;
  alreadyReleased: boolean;
}

const KNOWN_TICKETING_CONFLICT_CODES = [
  'SESSION_UPDATE_GATE_CONFLICT',
  'STALE_GATE_OWNER',
  'SESSION_REVISION_MISMATCH',
  'SESSION_NOT_SALEABLE',
  'SESSION_SALES_CLOSED',
  'INVENTORY_HISTORY_CONFLICT',
] as const;

export type TicketingConflictCode = (typeof KNOWN_TICKETING_CONFLICT_CODES)[number];

export function getUpstreamTicketingConflictCode(error: unknown): TicketingConflictCode | null {
  if (!(error instanceof AppException) || error.code !== ERROR_CODES.CONFLICT) {
    return null;
  }
  const details = error.details as Record<string, unknown> | undefined;
  const code = details?.upstreamCode;
  if (
    typeof code === 'string' &&
    (KNOWN_TICKETING_CONFLICT_CODES as readonly string[]).includes(code)
  ) {
    return code as TicketingConflictCode;
  }
  return null;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function createAbortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function isAbortFailure(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError');
}

async function readJsonWithAbort(response: Response, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) {
    throw createAbortError();
  }

  const jsonPromise = response.json();
  jsonPromise.catch(() => undefined);

  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      jsonPromise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(createAbortError());
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

@Injectable()
export class TicketingClientService {
  private readonly logger = new Logger(TicketingClientService.name);

  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  /**
   * Synchronizes session seat inventory across Ticketing in deterministic batches
   * honoring MAX_SESSIONS_PER_SYNC_BATCH (200), MAX_TOTAL_SEATS_PER_BATCH (50,000),
   * and MAX_SEATS_PER_SESSION (5,000). Strictly validates every per-session result.
   */
  async syncSessionInventory(
    sessions: TicketingSessionInventoryPayload[],
    options?: { shouldContinue?: () => boolean },
  ): Promise<SyncSessionInventoryResult> {
    if (sessions.length === 0) {
      return { sessions: [], batchCount: 0 };
    }

    let batches: TicketingSessionInventoryPayload[][];
    try {
      batches = batchBySessionAndSeatLimits(
        sessions,
        MAX_SESSIONS_PER_SYNC_BATCH,
        MAX_TOTAL_SEATS_PER_BATCH,
        MAX_SEATS_PER_SESSION,
      );
    } catch (error) {
      throw new AppException(
        ERROR_CODES.INVALID_SEAT_LAYOUT,
        error instanceof Error ? error.message : 'Inventory payload exceeds supported limits',
        HttpStatus.BAD_REQUEST,
      );
    }

    const aggregated: SyncSessionInventoryItemResult[] = [];
    for (let i = 0; i < batches.length; i += 1) {
      if (options?.shouldContinue && !options.shouldContinue()) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Lifecycle lease ownership was lost before initiating the next inventory sync batch',
          HttpStatus.CONFLICT,
        );
      }
      const batch = batches[i];
      const expectedIds = new Set(batch.map((item) => item.sessionId));
      const data = await this.sendInternalRequest(
        '/api/v1/internal/sessions/inventory',
        'PUT',
        { sessions: batch },
        'sync-session-inventory',
      );

      const batchResults = this.parseAndValidateSyncResponse(data, expectedIds, i + 1);
      aggregated.push(...batchResults);
    }

    return {
      sessions: aggregated,
      batchCount: batches.length,
    };
  }

  /**
   * Ensures every requested session was explicitly returned as SYNCED.
   * Rejects CLOSED_SKIPPED or missing sessions so Event publication / session
   * inventory initialization never succeeds against closed or skipped inventory.
   */
  assertAllSessionsSynced(
    expectedSessionIds: readonly string[],
    result: SyncSessionInventoryResult,
  ): void {
    const byId = new Map(result.sessions.map((item) => [item.sessionId, item]));
    const skippedIds: string[] = [];
    const missingIds: string[] = [];

    for (const sessionId of expectedSessionIds) {
      const item = byId.get(sessionId);
      if (!item) {
        missingIds.push(sessionId);
      } else if (item.status !== 'SYNCED') {
        skippedIds.push(sessionId);
      }
    }

    if (missingIds.length > 0) {
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        `Ticketing Service did not return sync confirmation for session(s): ${missingIds.join(', ')}`,
        HttpStatus.SERVICE_UNAVAILABLE,
        { missingSessionIds: missingIds },
      );
    }

    if (skippedIds.length > 0) {
      throw new AppException(
        ERROR_CODES.INVENTORY_SYNC_REJECTED,
        `Ticketing Service skipped closed session(s) during inventory synchronization: ${skippedIds.join(', ')}. Closed sessions cannot be reopened.`,
        HttpStatus.CONFLICT,
        { closedSkippedSessionIds: skippedIds },
      );
    }
  }

  /**
   * Closes session sales in Ticketing in deterministic batches respecting
   * MAX_SESSIONS_PER_CLOSE_BATCH (200), MAX_TOTAL_SEATS_PER_BATCH (50,000),
   * and MAX_SEATS_PER_SESSION (5,000).
   */
  async closeSessionSales(
    sessions: TicketingCloseSalesSessionPayload[],
    reason: string,
    options?: { shouldContinue?: () => boolean },
  ): Promise<CloseSessionSalesResult> {
    if (sessions.length === 0) {
      return {
        sessionIds: [],
        closedSeatRows: 0,
        tombstonesInserted: 0,
        expiredOrders: 0,
        releasedSeats: 0,
        failedPendingPayments: 0,
        batchCount: 0,
      };
    }

    let batches: TicketingCloseSalesSessionPayload[][];
    try {
      batches = batchBySessionAndSeatLimits(
        sessions,
        MAX_SESSIONS_PER_CLOSE_BATCH,
        MAX_TOTAL_SEATS_PER_BATCH,
        MAX_SEATS_PER_SESSION,
      );
    } catch (error) {
      throw new AppException(
        ERROR_CODES.INVALID_SEAT_LAYOUT,
        error instanceof Error ? error.message : 'Sales closure payload exceeds supported limits',
        HttpStatus.BAD_REQUEST,
      );
    }

    const closedIds = new Set<string>();
    let closedSeatRows = 0;
    let tombstonesInserted = 0;
    let expiredOrders = 0;
    let releasedSeats = 0;
    let failedPendingPayments = 0;

    for (let i = 0; i < batches.length; i += 1) {
      if (options?.shouldContinue && !options.shouldContinue()) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Lifecycle lease ownership was lost before initiating the next sales closure batch',
          HttpStatus.CONFLICT,
        );
      }
      const batch = batches[i];
      const expectedIds = new Set(batch.map((item) => item.sessionId));
      const data = await this.sendInternalRequest(
        '/api/v1/internal/sessions/close-sales',
        'POST',
        { sessions: batch, reason },
        'close-session-sales',
      );

      const batchResult = this.parseAndValidateCloseResponse(data, expectedIds, i + 1);
      for (const id of batchResult.sessionIds) {
        closedIds.add(id);
      }
      closedSeatRows += batchResult.closedSeatRows;
      tombstonesInserted += batchResult.tombstonesInserted;
      expiredOrders += batchResult.expiredOrders;
      releasedSeats += batchResult.releasedSeats;
      failedPendingPayments += batchResult.failedPendingPayments;
    }

    return {
      sessionIds: [...closedIds],
      closedSeatRows,
      tombstonesInserted,
      expiredOrders,
      releasedSeats,
      failedPendingPayments,
      batchCount: batches.length,
    };
  }

  async retireSessionInventory(
    sessionId: string,
    seats: TicketingSeatSnapshot[],
    reason: string,
  ): Promise<void> {
    if (seats.length > MAX_SEATS_PER_SESSION) {
      throw new AppException(
        ERROR_CODES.INVALID_SEAT_LAYOUT,
        `Session ${sessionId} has ${seats.length} seats, exceeding the maximum limit of ${MAX_SEATS_PER_SESSION}.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const data = await this.sendInternalRequest(
      `/api/v1/internal/sessions/${encodeURIComponent(sessionId)}/retire-inventory`,
      'POST',
      { seats, reason },
      'retire-session-inventory',
    );
    this.parseAndValidateCloseResponse(data, new Set([sessionId]), 1);
  }

  async inspectSessionInventory(sessionId: string): Promise<SessionInventorySummary> {
    const data = await this.sendInternalRequest(
      `/api/v1/internal/sessions/${encodeURIComponent(sessionId)}/inventory-summary`,
      'GET',
      undefined,
      'inspect-session-inventory',
    );
    return this.parseInventorySummaryItem(data, sessionId);
  }

  async inspectSessionsInventoryBatch(
    sessionIds: readonly string[],
  ): Promise<{ sessions: SessionInventorySummary[] }> {
    const uniqueIds = [...new Set(sessionIds)];
    if (uniqueIds.length === 0) {
      return { sessions: [] };
    }
    const aggregated: SessionInventorySummary[] = [];
    for (let i = 0; i < uniqueIds.length; i += 200) {
      const chunk = uniqueIds.slice(i, i + 200);
      const data = await this.sendInternalRequest(
        '/api/v1/internal/sessions/inventory-summary',
        'POST',
        { sessionIds: chunk },
        'inspect-sessions-inventory-batch',
      );
      const raw = data.sessions;
      if (!Array.isArray(raw)) {
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Received malformed inventory summary batch from Ticketing Service',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      const byId = new Map<string, SessionInventorySummary>();
      for (const entry of raw) {
        if (typeof entry !== 'object' || entry === null) {
          throw new AppException(
            ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
            'Received malformed inventory summary entry from Ticketing Service',
            HttpStatus.SERVICE_UNAVAILABLE,
          );
        }
        const rec = entry as Record<string, unknown>;
        const sid = typeof rec.sessionId === 'string' ? rec.sessionId : '';
        if (!sid || !chunk.includes(sid) || byId.has(sid)) {
          throw new AppException(
            ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
            'Received unexpected or duplicate inventory summary entry from Ticketing Service',
            HttpStatus.SERVICE_UNAVAILABLE,
          );
        }
        byId.set(sid, this.parseInventorySummaryItem(rec, sid));
      }
      for (const expectedId of chunk) {
        const summary = byId.get(expectedId);
        if (!summary) {
          throw new AppException(
            ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
            `Ticketing Service omitted inventory summary for session ${expectedId}`,
            HttpStatus.SERVICE_UNAVAILABLE,
          );
        }
        aggregated.push(summary);
      }
    }
    return { sessions: aggregated };
  }

  async acquireSessionUpdateGate(
    sessionId: string,
    payload: {
      operationId: string;
      fencingToken: number;
      expectedRevision: number;
      alreadySyncedTargetRevision?: number;
    },
  ): Promise<AcquireSessionUpdateGateResult> {
    const data = await this.sendInternalRequest(
      `/api/v1/internal/sessions/${encodeURIComponent(sessionId)}/update-gate/acquire`,
      'POST',
      payload,
      'acquire-session-update-gate',
    );
    if (
      data.sessionId !== sessionId ||
      data.operationId !== payload.operationId ||
      data.fencingToken !== payload.fencingToken ||
      !isPositiveSafeInt(data.acceptedRevision) ||
      typeof data.acquired !== 'boolean' ||
      data.acquired !== true ||
      typeof data.alreadyHeld !== 'boolean'
    ) {
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Received invalid update gate acquisition response from Ticketing Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return {
      sessionId: data.sessionId,
      operationId: data.operationId,
      fencingToken: data.fencingToken,
      acceptedRevision: data.acceptedRevision,
      acquired: data.acquired,
      alreadyHeld: data.alreadyHeld,
    };
  }

  async syncSessionAcceptedRevision(
    sessionId: string,
    payload: {
      operationId: string;
      fencingToken: number;
      expectedRevision: number;
      newRevision: number;
    },
  ): Promise<SyncSessionAcceptedRevisionResult> {
    const data = await this.sendInternalRequest(
      `/api/v1/internal/sessions/${encodeURIComponent(sessionId)}/update-gate/sync-revision`,
      'POST',
      payload,
      'sync-session-accepted-revision',
    );
    if (
      data.sessionId !== sessionId ||
      data.operationId !== payload.operationId ||
      data.fencingToken !== payload.fencingToken ||
      data.acceptedRevision !== payload.newRevision ||
      typeof data.alreadySynced !== 'boolean'
    ) {
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Received invalid accepted revision sync response from Ticketing Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return {
      sessionId: data.sessionId,
      operationId: data.operationId,
      fencingToken: data.fencingToken,
      acceptedRevision: data.acceptedRevision,
      alreadySynced: data.alreadySynced,
    };
  }

  async releaseSessionUpdateGate(
    sessionId: string,
    payload: {
      operationId: string;
      fencingToken: number;
      expectedRevision: number;
    },
  ): Promise<ReleaseSessionUpdateGateResult> {
    const data = await this.sendInternalRequest(
      `/api/v1/internal/sessions/${encodeURIComponent(sessionId)}/update-gate/release`,
      'POST',
      payload,
      'release-session-update-gate',
    );
    if (
      data.sessionId !== sessionId ||
      data.operationId !== payload.operationId ||
      data.fencingToken !== payload.fencingToken ||
      data.acceptedRevision !== payload.expectedRevision ||
      typeof data.released !== 'boolean' ||
      data.released !== true ||
      typeof data.alreadyReleased !== 'boolean'
    ) {
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Received invalid update gate release response from Ticketing Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return {
      sessionId: data.sessionId,
      operationId: data.operationId,
      fencingToken: data.fencingToken,
      acceptedRevision: data.acceptedRevision,
      released: data.released,
      alreadyReleased: data.alreadyReleased,
    };
  }

  private parseInventorySummaryItem(
    data: Record<string, unknown>,
    expectedSessionId: string,
  ): SessionInventorySummary {
    if (
      data.sessionId !== expectedSessionId ||
      !isNonNegativeInt(data.totalSeats) ||
      !isNonNegativeInt(data.soldSeats) ||
      !isNonNegativeInt(data.activeReservedSeats) ||
      !isNonNegativeInt(data.availableSeats) ||
      data.soldSeats + data.activeReservedSeats + data.availableSeats !== data.totalSeats
    ) {
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Received invalid inventory summary from Ticketing Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return {
      sessionId: data.sessionId,
      totalSeats: data.totalSeats,
      soldSeats: data.soldSeats,
      activeReservedSeats: data.activeReservedSeats,
      availableSeats: data.availableSeats,
    };
  }

  private parseAndValidateSyncResponse(
    data: Record<string, unknown>,
    expectedIds: Set<string>,
    batchNumber: number,
  ): SyncSessionInventoryItemResult[] {
    const rawSessions = data.sessions;
    if (!Array.isArray(rawSessions)) {
      this.logger.error(
        `Ticketing sync-session-inventory batch ${batchNumber} returned non-array sessions payload.`,
      );
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Received malformed inventory sync result from Ticketing Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const seen = new Set<string>();
    const validated: SyncSessionInventoryItemResult[] = [];

    for (const entry of rawSessions) {
      if (typeof entry !== 'object' || entry === null) {
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Received malformed session entry in Ticketing inventory sync result',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      const item = entry as Record<string, unknown>;
      const sessionId = item.sessionId;
      const status = item.status;

      if (
        typeof sessionId !== 'string' ||
        !expectedIds.has(sessionId) ||
        seen.has(sessionId) ||
        (status !== 'SYNCED' && status !== 'CLOSED_SKIPPED') ||
        !isNonNegativeInt(item.inserted) ||
        !isNonNegativeInt(item.updated) ||
        !isNonNegativeInt(item.deleted) ||
        !isNonNegativeInt(item.preserved)
      ) {
        this.logger.error(
          `Ticketing sync-session-inventory batch ${batchNumber} returned invalid item payload.`,
        );
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Received invalid session sync result from Ticketing Service',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      seen.add(sessionId);
      validated.push({
        sessionId,
        status,
        inserted: item.inserted,
        updated: item.updated,
        deleted: item.deleted,
        preserved: item.preserved,
      });
    }

    if (seen.size !== expectedIds.size) {
      this.logger.error(
        `Ticketing sync-session-inventory batch ${batchNumber} omitted one or more expected session IDs.`,
      );
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Ticketing Service returned an incomplete inventory sync result',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return validated;
  }

  private parseAndValidateCloseResponse(
    data: Record<string, unknown>,
    expectedIds: Set<string>,
    batchNumber: number,
  ): Omit<CloseSessionSalesResult, 'batchCount'> {
    const rawIds = data.sessionIds;
    if (
      !Array.isArray(rawIds) ||
      rawIds.some((id) => typeof id !== 'string') ||
      !isNonNegativeInt(data.closedSeatRows) ||
      !isNonNegativeInt(data.tombstonesInserted) ||
      !isNonNegativeInt(data.expiredOrders) ||
      !isNonNegativeInt(data.releasedSeats) ||
      !isNonNegativeInt(data.failedPendingPayments)
    ) {
      this.logger.error(
        `Ticketing close-session-sales batch ${batchNumber} returned invalid payload.`,
      );
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Received invalid sales closure result from Ticketing Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const seen = new Set<string>();
    for (const id of rawIds as string[]) {
      if (!expectedIds.has(id) || seen.has(id)) {
        this.logger.error(
          `Ticketing close-session-sales batch ${batchNumber} returned unexpected or duplicate sessionId.`,
        );
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Ticketing Service returned an invalid sales closure result',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      seen.add(id);
    }

    if (seen.size !== expectedIds.size) {
      this.logger.error(
        `Ticketing close-session-sales batch ${batchNumber} omitted expected sessionId.`,
      );
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Ticketing Service returned an incomplete sales closure result',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return {
      sessionIds: [...seen],
      closedSeatRows: data.closedSeatRows,
      tombstonesInserted: data.tombstonesInserted,
      expiredOrders: data.expiredOrders,
      releasedSeats: data.releasedSeats,
      failedPendingPayments: data.failedPendingPayments,
    };
  }

  private async sendInternalRequest(
    path: string,
    method: 'GET' | 'PUT' | 'POST',
    body: unknown,
    operationLabel: string,
  ): Promise<Record<string, unknown>> {
    const baseUrl = this.configService.get('TICKETING_SERVICE_URL', { infer: true });
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let response: Response;
      try {
        response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            [INTERNAL_SERVICE_KEY_HEADER]: internalServiceKey,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: controller.signal,
        });
      } catch (error) {
        const reason = isAbortFailure(error, controller.signal) ? 'timeout' : 'network error';
        this.logger.error(`Ticketing ${operationLabel} request failed (${reason}).`);
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Unable to synchronize session state with Ticketing Service at this time',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      if (response.status === HttpStatus.CONFLICT) {
        let message = 'Ticketing Service rejected the inventory operation due to a conflict';
        let upstreamCode: string | undefined;
        try {
          const parsed = (await readJsonWithAbort(response, controller.signal)) as Record<
            string,
            unknown
          >;
          const errObj = parsed?.error as Record<string, unknown> | undefined;
          if (typeof errObj?.message === 'string') {
            message = errObj.message;
          }
          if (
            typeof errObj?.code === 'string' &&
            (KNOWN_TICKETING_CONFLICT_CODES as readonly string[]).includes(errObj.code)
          ) {
            upstreamCode = errObj.code;
          }
        } catch {
          // Keep default conflict message
        }
        throw new AppException(
          ERROR_CODES.CONFLICT,
          message,
          HttpStatus.CONFLICT,
          upstreamCode ? { upstreamCode } : undefined,
        );
      }

      if (!response.ok) {
        this.logger.error(
          `Ticketing ${operationLabel} returned unexpected HTTP status ${response.status}.`,
        );
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Unable to synchronize session state with Ticketing Service at this time',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      let payload: unknown;
      try {
        payload = await readJsonWithAbort(response, controller.signal);
      } catch (error) {
        const reason = isAbortFailure(error, controller.signal) ? 'timeout' : 'invalid JSON';
        this.logger.error(`Ticketing ${operationLabel} response failed (${reason}).`);
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Received invalid response from Ticketing Service',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      if (
        typeof payload !== 'object' ||
        payload === null ||
        (payload as Record<string, unknown>).success !== true ||
        typeof (payload as Record<string, unknown>).data !== 'object' ||
        (payload as Record<string, unknown>).data === null
      ) {
        this.logger.error(`Ticketing ${operationLabel} response envelope was malformed.`);
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Received malformed response envelope from Ticketing Service',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      return (payload as Record<string, unknown>).data as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
    }
  }
}

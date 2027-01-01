import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma, type EventStatus, type SessionStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  LIFECYCLE_LEASE_RENEW_INTERVAL_MS,
  LIFECYCLE_LEASE_SECONDS,
  MAX_SEATS_PER_SESSION,
  SESSION_PENDING_OPERATIONS,
  computeLifecycleBackoffMs,
  type SessionPendingOperation,
} from '../common/constants/inventory-limits.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import {
  computeEventAggregateStatus,
  sortUniqueIds,
} from '../common/utils/event-lifecycle.util.js';
import {
  isCheckConstraintError,
  isUniqueConstraintError,
} from '../common/utils/prisma-error.util.js';
import { isDateBeforeTodayInTehran } from '../common/utils/business-time.util.js';
import {
  dateStringToPrismaDate,
  formatDateOnly,
  formatTimeToHHMM,
} from '../common/utils/time-format.util.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  TicketingClientService,
  getUpstreamTicketingConflictCode,
  type TicketingSeatSnapshot,
} from '../ticketing-client/ticketing-client.service.js';
import type { InternalTenantSessionsByDateRangeDto } from './dto/internal-batch-session-metadata.dto.js';
import type { CreateSessionDto, UpdateSessionDto } from './dto/session.dto.js';

export interface SessionResponse {
  id: string;
  eventId: string;
  venueId: string;
  timeSlotId: string;
  sessionDate: string;
  ticketPrice: string;
  status: SessionStatus;
  pendingOperation: string | null;
  pendingOperationLastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  timeSlot?: {
    startsAt: string;
    endsAt: string;
  };
}

export interface SessionTransitionResponse {
  session: SessionResponse;
  eventStatus: EventStatus;
}

interface LockedEventRow {
  id: string;
  tenantId: string;
  status: EventStatus;
  pendingOperation: string | null;
}

interface LockedVenueRow {
  id: string;
  tenant_id: string | null;
  is_catalog: boolean;
  is_active: boolean;
}

interface LockedTimeSlotRow {
  id: string;
  is_active: boolean;
}

interface LockedSessionRow {
  id: string;
  event_id: string;
  venue_id: string;
  time_slot_id: string;
  session_date: Date;
  ticket_price: bigint;
  status: SessionStatus;
  revision: number;
  pending_operation: string | null;
  pending_operation_attempts: number;
  pending_operation_claim_token: string | null;
  pending_operation_lease_expires_at: Date | null;
  pending_update_payload: unknown;
}

const SESSION_PENDING_UPDATE_STAGES = [
  'PREPARED',
  'GATE_ACQUIRED',
  'INVENTORY_SYNCED',
  'ROLLING_BACK_INVENTORY',
  'EM_UPDATED',
  'REVISION_SYNCED',
  'ABORTING',
] as const;

export type SessionPendingUpdateStage = (typeof SESSION_PENDING_UPDATE_STAGES)[number];

export interface SessionPendingUpdateFields {
  venueId: string;
  timeSlotId: string;
  sessionDate: string;
  ticketPrice: string;
}

export type SessionUpdateAbortCode =
  | 'SESSION_HAS_TICKET_ACTIVITY'
  | 'SESSION_SCHEDULE_CONFLICT'
  | 'SESSION_IMMUTABLE'
  | 'CONFLICT'
  | 'VENUE_INACTIVE'
  | 'TIME_SLOT_INACTIVE'
  | 'VENUE_NOT_FOUND'
  | 'TIME_SLOT_NOT_FOUND'
  | 'INVALID_SEAT_LAYOUT'
  | 'VENUE_NO_SEATS'
  | 'VALIDATION_ERROR';

export interface SessionUpdateAbortReason {
  code: SessionUpdateAbortCode;
  message: string;
  details?: unknown;
}

export interface SessionPendingUpdateRecord {
  operationId: string;
  ownerEpoch: number;
  stage: SessionPendingUpdateStage;
  baseRevision: number;
  targetRevision: number;
  previous: SessionPendingUpdateFields;
  target: SessionPendingUpdateFields;
  venueChanged: boolean;
  previousSeats?: TicketingSeatSnapshot[];
  targetSeats?: TicketingSeatSnapshot[];
  abortReason?: SessionUpdateAbortReason;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const NON_NEGATIVE_INT_STRING_REGEX = /^\d+$/;

const ABORT_CODES_SET = new Set<string>([
  'SESSION_HAS_TICKET_ACTIVITY',
  'SESSION_SCHEDULE_CONFLICT',
  'SESSION_IMMUTABLE',
  'CONFLICT',
  'VENUE_INACTIVE',
  'TIME_SLOT_INACTIVE',
  'VENUE_NOT_FOUND',
  'TIME_SLOT_NOT_FOUND',
  'INVALID_SEAT_LAYOUT',
  'VENUE_NO_SEATS',
  'VALIDATION_ERROR',
]);

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isKnownSessionPendingOperation(value: string): value is SessionPendingOperation {
  return (SESSION_PENDING_OPERATIONS as readonly string[]).includes(value);
}

function parseSeatSnapshotArray(raw: unknown): TicketingSeatSnapshot[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SEATS_PER_SESSION) {
    return null;
  }
  const result: TicketingSeatSnapshot[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return null;
    const item = entry as Record<string, unknown>;
    if (
      typeof item.seatId !== 'string' ||
      !UUID_REGEX.test(item.seatId) ||
      typeof item.rowLabel !== 'string' ||
      item.rowLabel.trim().length === 0 ||
      typeof item.seatNumber !== 'number' ||
      !Number.isSafeInteger(item.seatNumber) ||
      item.seatNumber < 1
    ) {
      return null;
    }
    result.push({
      seatId: item.seatId,
      rowLabel: item.rowLabel,
      seatNumber: item.seatNumber,
    });
  }
  return result;
}

function parseUpdateFields(raw: unknown): SessionPendingUpdateFields | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.venueId !== 'string' ||
    !UUID_REGEX.test(rec.venueId) ||
    typeof rec.timeSlotId !== 'string' ||
    !UUID_REGEX.test(rec.timeSlotId) ||
    typeof rec.sessionDate !== 'string' ||
    !DATE_ONLY_REGEX.test(rec.sessionDate) ||
    typeof rec.ticketPrice !== 'string' ||
    !NON_NEGATIVE_INT_STRING_REGEX.test(rec.ticketPrice)
  ) {
    return null;
  }
  try {
    dateStringToPrismaDate(rec.sessionDate);
  } catch {
    return null;
  }
  return {
    venueId: rec.venueId,
    timeSlotId: rec.timeSlotId,
    sessionDate: rec.sessionDate,
    ticketPrice: rec.ticketPrice,
  };
}

export function parsePendingUpdatePayload(raw: unknown): SessionPendingUpdateRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.operationId !== 'string' ||
    !UUID_REGEX.test(rec.operationId) ||
    !isPositiveSafeInt(rec.ownerEpoch) ||
    typeof rec.stage !== 'string' ||
    !(SESSION_PENDING_UPDATE_STAGES as readonly string[]).includes(rec.stage) ||
    !isPositiveSafeInt(rec.baseRevision) ||
    !isPositiveSafeInt(rec.targetRevision) ||
    rec.targetRevision !== rec.baseRevision + 1 ||
    typeof rec.venueChanged !== 'boolean'
  ) {
    return null;
  }

  const previous = parseUpdateFields(rec.previous);
  const target = parseUpdateFields(rec.target);
  if (!previous || !target) {
    return null;
  }

  let previousSeats: TicketingSeatSnapshot[] | undefined;
  let targetSeats: TicketingSeatSnapshot[] | undefined;
  if (rec.venueChanged) {
    const parsedPrev = parseSeatSnapshotArray(rec.previousSeats);
    const parsedTarget = parseSeatSnapshotArray(rec.targetSeats);
    if (!parsedPrev || !parsedTarget) {
      return null;
    }
    previousSeats = parsedPrev;
    targetSeats = parsedTarget;
  }

  let abortReason: SessionUpdateAbortReason | undefined;
  if (rec.abortReason !== undefined) {
    if (typeof rec.abortReason !== 'object' || rec.abortReason === null) {
      return null;
    }
    const ar = rec.abortReason as Record<string, unknown>;
    if (
      typeof ar.code !== 'string' ||
      !ABORT_CODES_SET.has(ar.code) ||
      typeof ar.message !== 'string'
    ) {
      return null;
    }
    abortReason = {
      code: ar.code as SessionUpdateAbortCode,
      message: ar.message,
      ...(ar.details !== undefined ? { details: ar.details } : {}),
    };
  }

  return {
    operationId: rec.operationId,
    ownerEpoch: rec.ownerEpoch,
    stage: rec.stage as SessionPendingUpdateStage,
    baseRevision: rec.baseRevision,
    targetRevision: rec.targetRevision,
    previous,
    target,
    venueChanged: rec.venueChanged,
    ...(previousSeats ? { previousSeats } : {}),
    ...(targetSeats ? { targetSeats } : {}),
    ...(abortReason ? { abortReason } : {}),
  };
}

function abortStatusForCode(code: SessionUpdateAbortCode): HttpStatus {
  switch (code) {
    case 'VENUE_NOT_FOUND':
    case 'TIME_SLOT_NOT_FOUND':
      return HttpStatus.NOT_FOUND;
    case 'TIME_SLOT_INACTIVE':
    case 'INVALID_SEAT_LAYOUT':
    case 'VENUE_NO_SEATS':
    case 'VALIDATION_ERROR':
      return HttpStatus.BAD_REQUEST;
    default:
      return HttpStatus.CONFLICT;
  }
}

const MAX_PG_BIGINT = 9223372036854775807n;

function parseNonNegativeBigInt(raw: string): bigint {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new AppException(
      ERROR_CODES.VALIDATION_ERROR,
      'ticketPrice must be a non-negative integer decimal string',
      HttpStatus.BAD_REQUEST,
    );
  }
  const value = BigInt(trimmed);
  if (value < 0n || value > MAX_PG_BIGINT) {
    throw new AppException(
      ERROR_CODES.VALIDATION_ERROR,
      'ticketPrice must be between 0 and 9223372036854775807',
      HttpStatus.BAD_REQUEST,
    );
  }
  return value;
}

function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSensitiveText(raw).slice(0, 1000);
}

function clearSessionPendingData(): Prisma.SessionUpdateInput {
  return {
    pendingOperation: null,
    pendingOperationAt: null,
    pendingOperationAttempts: 0,
    pendingOperationNextRetryAt: null,
    pendingOperationLastError: null,
    pendingOperationClaimToken: null,
    pendingOperationLeaseExpiresAt: null,
    pendingUpdatePayload: Prisma.DbNull,
  };
}

function isLeaseActive(leaseExpiresAt: Date | null | undefined, now = new Date()): boolean {
  return leaseExpiresAt instanceof Date && leaseExpiresAt.getTime() > now.getTime();
}

function mapSession(session: {
  id: string;
  eventId: string;
  venueId: string;
  timeSlotId: string;
  sessionDate: Date;
  ticketPrice: bigint;
  status: SessionStatus;
  pendingOperation?: string | null;
  pendingOperationLastError?: string | null;
  createdAt: Date;
  updatedAt: Date;
  timeSlot?: { startsAt: Date; endsAt: Date };
}): SessionResponse {
  return {
    id: session.id,
    eventId: session.eventId,
    venueId: session.venueId,
    timeSlotId: session.timeSlotId,
    sessionDate: formatDateOnly(session.sessionDate),
    ticketPrice: session.ticketPrice.toString(),
    status: session.status,
    pendingOperation: session.pendingOperation ?? null,
    pendingOperationLastError: session.pendingOperationLastError ?? null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.timeSlot
      ? {
          timeSlot: {
            startsAt: formatTimeToHHMM(session.timeSlot.startsAt),
            endsAt: formatTimeToHHMM(session.timeSlot.endsAt),
          },
        }
      : {}),
  };
}

@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ticketingClient: TicketingClientService,
  ) {}

  async getTicketingContext(sessionId: string) {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      include: {
        event: {
          select: {
            id: true,
            tenantId: true,
            title: true,
            category: true,
            status: true,
            salesStartAt: true,
            pendingOperation: true,
          },
        },
        venue: {
          select: {
            id: true,
            name: true,
            city: true,
          },
        },
        timeSlot: {
          select: {
            id: true,
            startsAt: true,
            endsAt: true,
          },
        },
      },
    });

    if (!session) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_FOUND,
        'Session not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const eventPendingOperation = session.event.pendingOperation ?? null;
    const sessionPendingOperation = session.pendingOperation ?? null;
    const salesEligible =
      session.event.status === 'PUBLISHED' &&
      session.status === 'SCHEDULED' &&
      eventPendingOperation === null &&
      sessionPendingOperation === null;

    return {
      sessionId: session.id,
      sessionRevision: session.revision ?? 1,
      eventId: session.event.id,
      tenantId: session.event.tenantId,
      eventTitle: session.event.title,
      eventCategory: session.event.category,
      ticketPrice: session.ticketPrice.toString(),
      eventStatus: session.event.status,
      sessionStatus: session.status,
      eventPendingOperation,
      sessionPendingOperation,
      salesEligible,
      salesStartAt: session.event.salesStartAt?.toISOString() ?? null,
      venueId: session.venue.id,
      venueName: session.venue.name,
      venueCity: session.venue.city,
      timeSlotId: session.timeSlot.id,
      slotDate: formatDateOnly(session.sessionDate),
      startTime: formatTimeToHHMM(session.timeSlot.startsAt),
      endTime: formatTimeToHHMM(session.timeSlot.endsAt),
    };
  }

  async getBatchSessionMetadata(sessionIds: readonly string[]) {
    const uniqueIds = [...new Set(sessionIds)];
    if (uniqueIds.length === 0) {
      return { sessions: [] };
    }
    const sessions = await this.prisma.session.findMany({
      where: { id: { in: uniqueIds } },
      include: {
        event: {
          select: {
            id: true,
            tenantId: true,
            title: true,
            category: true,
            status: true,
            salesStartAt: true,
          },
        },
        venue: { select: { id: true, name: true, city: true } },
        timeSlot: { select: { id: true, startsAt: true, endsAt: true } },
      },
    });
    return {
      sessions: sessions.map((session) => ({
        sessionId: session.id,
        eventId: session.event.id,
        tenantId: session.event.tenantId,
        eventTitle: session.event.title,
        eventCategory: session.event.category,
        eventStatus: session.event.status,
        sessionStatus: session.status,
        salesStartAt: session.event.salesStartAt?.toISOString() ?? null,
        venueId: session.venue.id,
        venueName: session.venue.name,
        venueCity: session.venue.city,
        timeSlotId: session.timeSlot.id,
        slotDate: formatDateOnly(session.sessionDate),
        startTime: formatTimeToHHMM(session.timeSlot.startsAt),
        endTime: formatTimeToHHMM(session.timeSlot.endsAt),
      })),
    };
  }

  async listTenantSessionsForDateRange(dto: InternalTenantSessionsByDateRangeDto) {
    const fromDate = dateStringToPrismaDate(dto.from);
    const toDate = dateStringToPrismaDate(dto.to);
    if (fromDate.getTime() > toDate.getTime()) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'from date cannot be after to date',
        HttpStatus.BAD_REQUEST,
      );
    }

    const sessions = await this.prisma.session.findMany({
      where: {
        sessionDate: { gte: fromDate, lte: toDate },
        event: {
          tenantId: dto.tenantId,
          ...(dto.eventId ? { id: dto.eventId } : {}),
        },
      },
      include: {
        event: {
          select: {
            id: true,
            tenantId: true,
            title: true,
            category: true,
            status: true,
            salesStartAt: true,
          },
        },
        venue: { select: { id: true, name: true, city: true } },
        timeSlot: { select: { id: true, startsAt: true, endsAt: true } },
      },
      orderBy: [{ sessionDate: 'asc' }, { timeSlot: { startsAt: 'asc' } }, { id: 'asc' }],
    });

    return {
      sessions: sessions.map((session) => ({
        sessionId: session.id,
        eventId: session.event.id,
        tenantId: session.event.tenantId,
        eventTitle: session.event.title,
        eventCategory: session.event.category,
        eventStatus: session.event.status,
        sessionStatus: session.status,
        salesStartAt: session.event.salesStartAt?.toISOString() ?? null,
        venueId: session.venue.id,
        venueName: session.venue.name,
        venueCity: session.venue.city,
        timeSlotId: session.timeSlot.id,
        slotDate: formatDateOnly(session.sessionDate),
        startTime: formatTimeToHHMM(session.timeSlot.startsAt),
        endTime: formatTimeToHHMM(session.timeSlot.endsAt),
      })),
    };
  }

  async listEventSessions(tenantId: string, eventId: string): Promise<SessionResponse[]> {
    const event = await this.prisma.event.findFirst({
      where: { id: eventId, tenantId },
      select: { id: true },
    });
    if (!event) {
      throw new AppException(
        ERROR_CODES.EVENT_NOT_FOUND,
        'Event not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const sessions = await this.prisma.session.findMany({
      where: { eventId },
      include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
      orderBy: [{ sessionDate: 'asc' }, { timeSlot: { startsAt: 'asc' } }],
    });
    return sessions.map(mapSession);
  }

  async getSession(tenantId: string, sessionId: string): Promise<SessionResponse> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, event: { tenantId } },
      include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
    });
    if (!session) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_FOUND,
        'Session not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return mapSession(session);
  }

  /**
   * Schedules a session using strict lock ordering:
   * 1. Event row lock (FOR UPDATE)
   * 2. Venue row lock (FOR UPDATE)
   * 3. TimeSlot row lock (FOR UPDATE)
   *
   * When the parent event is PUBLISHED, ZERO HTTP calls run inside the transaction:
   * - Tx 1 persists the session with pendingOperation='INIT_INVENTORY' and a lease.
   * - Ticketing inventory sync runs outside the transaction (validated for SYNCED).
   * - Tx 2 clears pendingOperation on success; on failure, the durable pending flag
   *   blocks sales in Ticketing and is retried by LifecycleReconciliationService.
   */
  async createSession(
    tenantId: string,
    eventId: string,
    dto: CreateSessionDto,
  ): Promise<SessionResponse> {
    if (isDateBeforeTodayInTehran(dto.sessionDate)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'Session date must not be in the past (Asia/Tehran)',
        HttpStatus.BAD_REQUEST,
      );
    }
    const sessionDate = dateStringToPrismaDate(dto.sessionDate);
    const ticketPrice = parseNonNegativeBigInt(dto.ticketPrice);
    const sessionId = randomUUID();

    let prepared:
      | { kind: 'DRAFT_CREATED'; session: SessionResponse }
      | {
          kind: 'PENDING_INIT';
          sessionId: string;
          sessionRevision: number;
          claimToken: string;
          seats: TicketingSeatSnapshot[];
        };

    try {
      prepared = await this.prisma.$transaction(async (tx) => {
        const event = await this.lockEventOrThrow(tx, tenantId, eventId);
        if (event.pendingOperation !== null) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Event has a pending "${event.pendingOperation}" operation; cannot add sessions until it completes`,
            HttpStatus.CONFLICT,
          );
        }
        if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
          throw new AppException(
            ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
            `Cannot schedule sessions for an event in terminal status "${event.status}"`,
            HttpStatus.CONFLICT,
          );
        }

        const venue = await this.lockVenueOrThrow(tx, dto.venueId);
        await this.assertVenueSelectable(tx, tenantId, venue);

        const timeSlot = await this.lockTimeSlotOrThrow(tx, dto.timeSlotId);
        this.assertTimeSlotActive(timeSlot);

        const isPublished = event.status === 'PUBLISHED';
        const now = new Date();
        const leaseUntil = new Date(now.getTime() + LIFECYCLE_LEASE_SECONDS * 1000);
        const claimToken = isPublished ? randomUUID() : null;

        const created = await tx.session.create({
          data: {
            id: sessionId,
            eventId: event.id,
            venueId: dto.venueId,
            timeSlotId: dto.timeSlotId,
            sessionDate,
            ticketPrice,
            status: 'SCHEDULED',
            ...(isPublished
              ? {
                  pendingOperation: 'INIT_INVENTORY',
                  pendingOperationAt: now,
                  pendingOperationNextRetryAt: leaseUntil,
                  pendingOperationClaimToken: claimToken,
                  pendingOperationLeaseExpiresAt: leaseUntil,
                }
              : {}),
          },
          include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
        });

        if (!isPublished) {
          return { kind: 'DRAFT_CREATED' as const, session: mapSession(created) };
        }

        const seats = await this.loadVenueSeatSnapshots(tx, dto.venueId);
        return {
          kind: 'PENDING_INIT' as const,
          sessionId,
          sessionRevision: created.revision ?? 1,
          claimToken: claimToken!,
          seats,
        };
      });
    } catch (error) {
      if (isUniqueConstraintError(error, 'sessions_event_date_slot_key')) {
        throw new AppException(
          ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
          'This event already has a session scheduled on the same date and time slot',
          HttpStatus.CONFLICT,
        );
      }
      if (isUniqueConstraintError(error, 'sessions_venue_date_slot_key')) {
        throw new AppException(
          ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
          'This venue is already booked on the same date and time slot',
          HttpStatus.CONFLICT,
        );
      }
      if (isUniqueConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
          'Session conflicts with an existing scheduled session',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error, 'sessions_ticket_price_non_negative_check')) {
        throw new AppException(
          ERROR_CODES.VALIDATION_ERROR,
          'ticketPrice must not be negative',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }

    if (prepared.kind === 'DRAFT_CREATED') {
      return prepared.session;
    }

    return this.executeAndFinalizeInitInventory(
      tenantId,
      eventId,
      prepared.sessionId,
      prepared.claimToken,
      prepared.seats,
      prepared.sessionRevision,
    );
  }

  /**
   * Updates an eligible SCHEDULED session using strict lock ordering:
   * Event -> Venue(s) sorted by UUID -> TimeSlot(s) sorted by UUID -> Session
   *
   * - DRAFT event: updates immediately inside a single transaction and bumps revision.
   * - PUBLISHED event: runs a durable, recoverable, gate-fenced saga with ZERO HTTP calls
   *   inside open Prisma transactions and monotonic revision fencing (`R -> R+1`).
   * - All other event/session statuses: rejected with 409 SESSION_IMMUTABLE.
   */
  async updateSession(
    tenantId: string,
    sessionId: string,
    dto: UpdateSessionDto,
  ): Promise<SessionResponse> {
    if (dto.sessionDate !== undefined && isDateBeforeTodayInTehran(dto.sessionDate)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'Session date must not be in the past (Asia/Tehran)',
        HttpStatus.BAD_REQUEST,
      );
    }
    const parsedDate =
      dto.sessionDate !== undefined ? dateStringToPrismaDate(dto.sessionDate) : undefined;
    const parsedPrice =
      dto.ticketPrice !== undefined ? parseNonNegativeBigInt(dto.ticketPrice) : undefined;

    let prepared:
      | { kind: 'DRAFT_UPDATED'; session: SessionResponse }
      | {
          kind: 'PUBLISHED_PREPARED';
          eventId: string;
          claimToken: string;
          payload: SessionPendingUpdateRecord;
        };

    try {
      prepared = await this.prisma.$transaction(async (tx) => {
        const ref = await tx.session.findFirst({
          where: { id: sessionId, event: { tenantId } },
          select: { eventId: true },
        });
        if (!ref) {
          throw new AppException(
            ERROR_CODES.SESSION_NOT_FOUND,
            'Session not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const event = await this.lockEventOrThrow(tx, tenantId, ref.eventId);
        if (event.pendingOperation !== null) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Event has a pending "${event.pendingOperation}" operation and its sessions cannot be modified until it completes`,
            HttpStatus.CONFLICT,
          );
        }
        if (event.status !== 'DRAFT' && event.status !== 'PUBLISHED') {
          throw new AppException(
            ERROR_CODES.SESSION_IMMUTABLE,
            'Sessions can only be modified while the parent event is DRAFT or PUBLISHED and the session is SCHEDULED',
            HttpStatus.CONFLICT,
          );
        }

        const currentRefs = await tx.session.findFirst({
          where: { id: sessionId, eventId: event.id },
          select: { venueId: true, timeSlotId: true },
        });
        if (!currentRefs) {
          throw new AppException(
            ERROR_CODES.SESSION_NOT_FOUND,
            'Session not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const targetVenueId = dto.venueId ?? currentRefs.venueId;
        const venueChanging = targetVenueId !== currentRefs.venueId;
        if (venueChanging) {
          const orderedVenueIds = sortUniqueIds([currentRefs.venueId, targetVenueId]);
          const lockedVenues = new Map<string, LockedVenueRow>();
          for (const venueId of orderedVenueIds) {
            lockedVenues.set(venueId, await this.lockVenueOrThrow(tx, venueId));
          }
          await this.assertVenueSelectable(tx, tenantId, lockedVenues.get(targetVenueId)!);
        }

        const targetTimeSlotId = dto.timeSlotId ?? currentRefs.timeSlotId;
        const timeSlotChanging = targetTimeSlotId !== currentRefs.timeSlotId;
        if (timeSlotChanging) {
          const orderedSlotIds = sortUniqueIds([currentRefs.timeSlotId, targetTimeSlotId]);
          const lockedSlots = new Map<string, LockedTimeSlotRow>();
          for (const slotId of orderedSlotIds) {
            lockedSlots.set(slotId, await this.lockTimeSlotOrThrow(tx, slotId));
          }
          this.assertTimeSlotActive(lockedSlots.get(targetTimeSlotId)!);
        }

        const session = await this.lockSessionOrThrow(tx, sessionId, event.id);
        if (session.pending_operation !== null) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Session has a pending "${session.pending_operation}" operation and cannot be modified until it completes`,
            HttpStatus.CONFLICT,
          );
        }
        if (session.status !== 'SCHEDULED') {
          throw new AppException(
            ERROR_CODES.SESSION_IMMUTABLE,
            'Sessions can only be modified while the parent event is DRAFT or PUBLISHED and the session is SCHEDULED',
            HttpStatus.CONFLICT,
          );
        }

        if (event.status === 'DRAFT') {
          const data: Prisma.SessionUpdateInput = {
            revision: { increment: 1 },
          };
          if (venueChanging) {
            data.venue = { connect: { id: targetVenueId } };
          }
          if (timeSlotChanging) {
            data.timeSlot = { connect: { id: targetTimeSlotId } };
          }
          if (parsedDate !== undefined) {
            data.sessionDate = parsedDate;
          }
          if (parsedPrice !== undefined) {
            data.ticketPrice = parsedPrice;
          }

          const updated = await tx.session.update({
            where: { id: sessionId },
            data,
            include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
          });
          return { kind: 'DRAFT_UPDATED' as const, session: mapSession(updated) };
        }

        // PUBLISHED event: prepare durable gated UPDATE saga
        if (!isPositiveSafeInt(session.revision)) {
          throw new AppException(
            ERROR_CODES.CONFLICT,
            'Session revision state is invalid; refusing unsafe update',
            HttpStatus.CONFLICT,
          );
        }

        const previousDateStr = formatDateOnly(session.session_date);
        const targetDateStr = dto.sessionDate ?? previousDateStr;
        const targetDateObj = parsedDate ?? dateStringToPrismaDate(previousDateStr);
        const previousPriceStr = session.ticket_price.toString();
        const targetPriceStr =
          parsedPrice !== undefined ? parsedPrice.toString() : previousPriceStr;

        const scheduleChanged =
          venueChanging ||
          timeSlotChanging ||
          targetDateStr !== previousDateStr;
        if (scheduleChanged) {
          const conflict = await tx.session.findFirst({
            where: {
              id: { not: sessionId },
              sessionDate: targetDateObj,
              timeSlotId: targetTimeSlotId,
              OR: [{ eventId: event.id }, { venueId: targetVenueId }],
            },
            select: { id: true, eventId: true, venueId: true },
          });
          if (conflict) {
            throw new AppException(
              ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
              'Updated session conflicts with an existing session on the same date and time slot',
              HttpStatus.CONFLICT,
            );
          }
        }

        let previousSeats: TicketingSeatSnapshot[] | undefined;
        let targetSeats: TicketingSeatSnapshot[] | undefined;
        if (venueChanging) {
          previousSeats = await this.loadVenueSeatSnapshots(tx, session.venue_id);
          targetSeats = await this.loadVenueSeatSnapshots(tx, targetVenueId);
          if (previousSeats.length === 0 || targetSeats.length === 0) {
            throw new AppException(
              ERROR_CODES.VENUE_NO_SEATS,
              'Both current and target venues must contain physical seats for a published session update',
              HttpStatus.BAD_REQUEST,
            );
          }
          if (
            previousSeats.length > MAX_SEATS_PER_SESSION ||
            targetSeats.length > MAX_SEATS_PER_SESSION
          ) {
            throw new AppException(
              ERROR_CODES.INVALID_SEAT_LAYOUT,
              `Venue exceeds the maximum supported limit of ${MAX_SEATS_PER_SESSION} seats per session`,
              HttpStatus.BAD_REQUEST,
            );
          }
        }

        const now = new Date();
        const leaseUntil = new Date(now.getTime() + LIFECYCLE_LEASE_SECONDS * 1000);
        const claimToken = randomUUID();
        const operationId = randomUUID();
        const payload: SessionPendingUpdateRecord = {
          operationId,
          ownerEpoch: 1,
          stage: 'PREPARED',
          baseRevision: session.revision,
          targetRevision: session.revision + 1,
          previous: {
            venueId: session.venue_id,
            timeSlotId: session.time_slot_id,
            sessionDate: previousDateStr,
            ticketPrice: previousPriceStr,
          },
          target: {
            venueId: targetVenueId,
            timeSlotId: targetTimeSlotId,
            sessionDate: targetDateStr,
            ticketPrice: targetPriceStr,
          },
          venueChanged: venueChanging,
          ...(previousSeats ? { previousSeats } : {}),
          ...(targetSeats ? { targetSeats } : {}),
        };

        await tx.session.update({
          where: { id: sessionId },
          data: {
            pendingOperation: 'UPDATE',
            pendingOperationAt: now,
            pendingOperationAttempts: 0,
            pendingOperationNextRetryAt: leaseUntil,
            pendingOperationLastError: null,
            pendingOperationClaimToken: claimToken,
            pendingOperationLeaseExpiresAt: leaseUntil,
            pendingUpdatePayload: payload as unknown as Prisma.InputJsonValue,
          },
        });

        return {
          kind: 'PUBLISHED_PREPARED' as const,
          eventId: event.id,
          claimToken,
          payload,
        };
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
          'Updated session conflicts with an existing session on the same date and time slot',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.VALIDATION_ERROR,
          'ticketPrice must not be negative',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }

    if (prepared.kind === 'DRAFT_UPDATED') {
      return prepared.session;
    }

    return this.drivePublishedSessionUpdate(
      tenantId,
      prepared.eventId,
      sessionId,
      prepared.claimToken,
      prepared.payload,
      false,
    );
  }

  /**
   * Deletes a session belonging to a DRAFT event.
   * Rejects deletion if either the event or session has a pending Ticketing operation
   * (preventing orphaned sellable inventory from an in-flight publish saga).
   */
  async deleteSession(tenantId: string, sessionId: string): Promise<void> {
    const seatsSnapshot = await this.prisma.$transaction(async (tx) => {
      const ref = await tx.session.findFirst({
        where: { id: sessionId, event: { tenantId } },
        select: { eventId: true },
      });
      if (!ref) {
        throw new AppException(
          ERROR_CODES.SESSION_NOT_FOUND,
          'Session not found',
          HttpStatus.NOT_FOUND,
        );
      }

      const event = await this.lockEventOrThrow(tx, tenantId, ref.eventId);
      if (event.pendingOperation !== null) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Event has a pending "${event.pendingOperation}" operation; cannot delete sessions until it completes`,
          HttpStatus.CONFLICT,
        );
      }
      if (event.status !== 'DRAFT') {
        throw new AppException(
          ERROR_CODES.SESSION_IMMUTABLE,
          'Sessions of non-DRAFT events cannot be deleted; cancel the session instead to preserve history',
          HttpStatus.CONFLICT,
        );
      }

      const session = await this.lockSessionOrThrow(tx, sessionId, event.id);
      if (session.pending_operation !== null) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Session has a pending "${session.pending_operation}" operation and cannot be deleted until it completes`,
          HttpStatus.CONFLICT,
        );
      }
      const snapshot = await this.loadVenueSeatSnapshots(tx, session.venue_id);
      await tx.session.delete({ where: { id: sessionId } });
      return snapshot;
    });

    // Defense-in-depth retirement for DRAFT sessions (no inventory is expected to exist).
    try {
      await this.ticketingClient.retireSessionInventory(
        sessionId,
        seatsSnapshot,
        'SESSION_DELETED',
      );
    } catch (error) {
      this.logger.warn(
        `Deleted draft session ${sessionId}, best-effort Ticketing inventory retirement failed: ${sanitizeErrorMessage(error)}`,
      );
    }
  }

  async cancelSession(
    tenantId: string,
    sessionId: string,
  ): Promise<SessionTransitionResponse> {
    return this.transitionSession(tenantId, sessionId, 'CANCELLED');
  }

  async completeSession(
    tenantId: string,
    sessionId: string,
  ): Promise<SessionTransitionResponse> {
    return this.transitionSession(tenantId, sessionId, 'COMPLETED');
  }

  /**
   * Transitions a single Session independently using a durable two-phase saga
   * with ZERO HTTP calls inside open Prisma transactions:
   * 1. Short Tx 1: persist pending_operation ('CANCEL' | 'COMPLETE') and lease,
   *    causing Ticketing to fail closed immediately via ticketing-context.
   * 2. Outside Tx: call Ticketing closeSessionSales (batched) and validate result.
   * 3. Short Tx 2: finalize session status, clear pending metadata, and reconcile
   *    parent Event aggregate status.
   */
  private async transitionSession(
    tenantId: string,
    sessionId: string,
    targetStatus: 'CANCELLED' | 'COMPLETED',
  ): Promise<SessionTransitionResponse> {
    const targetOp: SessionPendingOperation =
      targetStatus === 'CANCELLED' ? 'CANCEL' : 'COMPLETE';

    const prepared = await this.prisma.$transaction(async (tx) => {
      const ref = await tx.session.findFirst({
        where: { id: sessionId, event: { tenantId } },
        select: { eventId: true },
      });
      if (!ref) {
        throw new AppException(
          ERROR_CODES.SESSION_NOT_FOUND,
          'Session not found',
          HttpStatus.NOT_FOUND,
        );
      }

      const event = await this.lockEventOrThrow(tx, tenantId, ref.eventId);
      if (event.pendingOperation !== null) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Event has a pending "${event.pendingOperation}" operation; cannot transition individual sessions until it completes`,
          HttpStatus.CONFLICT,
        );
      }
      if (event.status !== 'PUBLISHED') {
        throw new AppException(
          ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
          `Operational session transitions are only allowed on PUBLISHED events (current event status: "${event.status}")`,
          HttpStatus.CONFLICT,
        );
      }

      const session = await this.lockSessionOrThrow(tx, sessionId, event.id);
      if (session.status !== 'SCHEDULED') {
        throw new AppException(
          ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
          `Session in terminal status "${session.status}" cannot transition to "${targetStatus}"`,
          HttpStatus.CONFLICT,
        );
      }
      if (
        session.pending_operation !== null &&
        session.pending_operation !== targetOp
      ) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Session already has a pending "${session.pending_operation}" operation`,
          HttpStatus.CONFLICT,
        );
      }
      if (
        session.pending_operation === targetOp &&
        isLeaseActive(session.pending_operation_lease_expires_at)
      ) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Session "${targetOp}" operation is already in progress`,
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      const leaseUntil = new Date(now.getTime() + LIFECYCLE_LEASE_SECONDS * 1000);
      const claimToken = randomUUID();
      await tx.session.update({
        where: { id: sessionId },
        data: {
          pendingOperation: targetOp,
          ...(session.pending_operation !== targetOp ? { pendingOperationAt: now } : {}),
          pendingOperationNextRetryAt: leaseUntil,
          pendingOperationClaimToken: claimToken,
          pendingOperationLeaseExpiresAt: leaseUntil,
        },
      });

      const seatsSnapshot = await this.loadVenueSeatSnapshots(tx, session.venue_id);
      return { eventId: event.id, claimToken, seatsSnapshot };
    });

    return this.executeAndFinalizeSessionTransition(
      tenantId,
      prepared.eventId,
      sessionId,
      prepared.claimToken,
      targetStatus,
      prepared.seatsSnapshot,
    );
  }

  /**
   * Reconciles a single session with a persisted pending_operation
   * ('INIT_INVENTORY', 'UPDATE', 'CANCEL', or 'COMPLETE'). Safe to retry across restarts.
   * Unknown/unsupported pending_operation values fail closed without mutating session status,
   * clearing pending state, or releasing any gate.
   */
  async reconcilePendingSession(sessionId: string): Promise<boolean> {
    const claim = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          event_id: string;
          venue_id: string;
          status: SessionStatus;
          revision?: number;
          pending_operation: string | null;
          pending_operation_attempts?: number;
          pending_update_payload?: unknown;
        }>
      >`
        SELECT
          id,
          event_id,
          venue_id,
          status,
          revision,
          pending_operation,
          pending_operation_attempts,
          pending_update_payload
        FROM sessions
        WHERE id = ${sessionId}::uuid
          AND pending_operation IS NOT NULL
          AND (pending_operation_next_retry_at IS NULL OR pending_operation_next_retry_at <= NOW())
          AND (pending_operation_lease_expires_at IS NULL OR pending_operation_lease_expires_at <= NOW())
        FOR UPDATE SKIP LOCKED
      `;

      const row = locked[0];
      if (!row || !row.pending_operation) {
        return null;
      }

      if (!isKnownSessionPendingOperation(row.pending_operation)) {
        const nextAttempts = (row.pending_operation_attempts ?? 0) + 1;
        await tx.session.update({
          where: { id: row.id },
          data: {
            pendingOperationAttempts: nextAttempts,
            pendingOperationNextRetryAt: new Date(
              Date.now() + computeLifecycleBackoffMs(nextAttempts),
            ),
            pendingOperationLastError: sanitizeErrorMessage(
              `Unsupported pending_operation "${row.pending_operation}"; failing closed without changing session status or clearing pending state`,
            ),
            pendingOperationClaimToken: null,
            pendingOperationLeaseExpiresAt: null,
          },
        });
        this.logger.error(
          `Session ${row.id} has unknown pending_operation "${row.pending_operation}"; failing closed.`,
        );
        return null;
      }

      const event = await tx.event.findUnique({
        where: { id: row.event_id },
        select: { tenantId: true, pendingOperation: true },
      });
      if (!event || event.pendingOperation !== null) {
        return null;
      }

      if (row.pending_operation === 'UPDATE') {
        const parsedUpdate = parsePendingUpdatePayload(row.pending_update_payload);
        if (!parsedUpdate) {
          const nextAttempts = (row.pending_operation_attempts ?? 0) + 1;
          await tx.session.update({
            where: { id: row.id },
            data: {
              pendingOperationAttempts: nextAttempts,
              pendingOperationNextRetryAt: new Date(
                Date.now() + computeLifecycleBackoffMs(nextAttempts),
              ),
              pendingOperationLastError: sanitizeErrorMessage(
                'Session pending UPDATE payload is missing or malformed; failing closed without clearing pending state or releasing gate',
              ),
              pendingOperationClaimToken: null,
              pendingOperationLeaseExpiresAt: null,
            },
          });
          this.logger.error(
            `Session ${row.id} pending UPDATE has missing or malformed payload; failing closed.`,
          );
          return null;
        }

        const nextPayload: SessionPendingUpdateRecord = {
          ...parsedUpdate,
          ownerEpoch: parsedUpdate.ownerEpoch + 1,
        };
        const leaseUntil = new Date(Date.now() + LIFECYCLE_LEASE_SECONDS * 1000);
        const claimToken = randomUUID();
        await tx.session.update({
          where: { id: row.id },
          data: {
            pendingOperationNextRetryAt: leaseUntil,
            pendingOperationClaimToken: claimToken,
            pendingOperationLeaseExpiresAt: leaseUntil,
            pendingUpdatePayload: nextPayload as unknown as Prisma.InputJsonValue,
          },
        });

        return {
          sessionId: row.id,
          eventId: row.event_id,
          tenantId: event.tenantId,
          claimToken,
          operation: 'UPDATE' as const,
          updatePayload: nextPayload,
        };
      }

      const seats = await this.loadVenueSeatSnapshots(tx, row.venue_id);
      const leaseUntil = new Date(Date.now() + LIFECYCLE_LEASE_SECONDS * 1000);
      const claimToken = randomUUID();
      await tx.session.update({
        where: { id: row.id },
        data: {
          pendingOperationNextRetryAt: leaseUntil,
          pendingOperationClaimToken: claimToken,
          pendingOperationLeaseExpiresAt: leaseUntil,
        },
      });

      return {
        sessionId: row.id,
        eventId: row.event_id,
        tenantId: event.tenantId,
        claimToken,
        operation: row.pending_operation,
        sessionRevision: row.revision ?? 1,
        seats,
      };
    });

    if (!claim) {
      return false;
    }

    switch (claim.operation) {
      case 'INIT_INVENTORY': {
        await this.executeAndFinalizeInitInventory(
          claim.tenantId,
          claim.eventId,
          claim.sessionId,
          claim.claimToken,
          claim.seats,
          claim.sessionRevision,
        );
        return true;
      }
      case 'UPDATE': {
        await this.drivePublishedSessionUpdate(
          claim.tenantId,
          claim.eventId,
          claim.sessionId,
          claim.claimToken,
          claim.updatePayload,
          true,
        );
        return true;
      }
      case 'CANCEL': {
        await this.executeAndFinalizeSessionTransition(
          claim.tenantId,
          claim.eventId,
          claim.sessionId,
          claim.claimToken,
          'CANCELLED',
          claim.seats,
        );
        return true;
      }
      case 'COMPLETE': {
        await this.executeAndFinalizeSessionTransition(
          claim.tenantId,
          claim.eventId,
          claim.sessionId,
          claim.claimToken,
          'COMPLETED',
          claim.seats,
        );
        return true;
      }
      default: {
        const _exhaustive: never = claim;
        throw new AppException(
          ERROR_CODES.CONFLICT,
          `Unsupported pending session operation: ${String((_exhaustive as { operation?: unknown }).operation)}`,
          HttpStatus.CONFLICT,
        );
      }
    }
  }

  async renewSessionClaimLease(
    sessionId: string,
    claimToken: string,
    expectedOp: SessionPendingOperation,
    leaseSeconds = LIFECYCLE_LEASE_SECONDS,
  ): Promise<boolean> {
    const renewed = await this.prisma.$executeRaw`
      UPDATE sessions
      SET pending_operation_lease_expires_at = NOW() + (${leaseSeconds} * INTERVAL '1 second'),
          pending_operation_next_retry_at = NOW() + (${leaseSeconds} * INTERVAL '1 second')
      WHERE id = ${sessionId}::uuid
        AND pending_operation = ${expectedOp}
        AND pending_operation_claim_token = ${claimToken}::uuid
    `;
    return Number(renewed) === 1;
  }

  private startSessionLeaseHeartbeat(
    sessionId: string,
    claimToken: string,
    expectedOp: SessionPendingOperation,
    intervalMs = LIFECYCLE_LEASE_RENEW_INTERVAL_MS,
  ): { stop: () => Promise<void>; isOwnershipLost: () => boolean } {
    let stopped = false;
    let ownershipLost = false;
    let inFlight: Promise<void> | null = null;
    const timer = setInterval(() => {
      if (stopped || ownershipLost || inFlight) {
        return;
      }
      inFlight = this.renewSessionClaimLease(sessionId, claimToken, expectedOp)
        .then((renewed) => {
          if (!renewed) {
            ownershipLost = true;
            stopped = true;
            clearInterval(timer);
            this.logger.warn(
              `Session ${sessionId} (${expectedOp}) lease renewal returned false; claim ownership lost.`,
            );
          }
        })
        .catch((error: unknown) => {
          ownershipLost = true;
          stopped = true;
          clearInterval(timer);
          this.logger.warn(
            `Session ${sessionId} (${expectedOp}) lease renewal failed; treating claim ownership as uncertain: ${sanitizeErrorMessage(error)}`,
          );
        })
        .finally(() => {
          inFlight = null;
        });
    }, intervalMs);
    timer.unref?.();

    return {
      isOwnershipLost: () => ownershipLost,
      stop: async () => {
        stopped = true;
        clearInterval(timer);
        const current = inFlight;
        if (current) {
          await current;
        }
      },
    };
  }

  private async drivePublishedSessionUpdate(
    tenantId: string,
    eventId: string,
    sessionId: string,
    claimToken: string,
    initialPayload: SessionPendingUpdateRecord,
    isReconcile: boolean,
  ): Promise<SessionResponse> {
    const heartbeat = this.startSessionLeaseHeartbeat(sessionId, claimToken, 'UPDATE');
    let state: SessionPendingUpdateRecord = { ...initialPayload };
    let needsGateOwnershipSync = isReconcile;

    const assertOwned = (): void => {
      if (heartbeat.isOwnershipLost()) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Session UPDATE lease ownership was lost',
          HttpStatus.CONFLICT,
        );
      }
    };

    const persistStage = async (nextState: SessionPendingUpdateRecord): Promise<void> => {
      assertOwned();
      await this.prisma.$transaction(async (tx) => {
        const event = await this.lockEventOrThrow(tx, tenantId, eventId);
        const session = await this.lockSessionOrThrow(tx, sessionId, eventId);
        if (
          event.pendingOperation !== null ||
          session.pending_operation !== 'UPDATE' ||
          session.pending_operation_claim_token !== claimToken
        ) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            'Session UPDATE claim ownership changed concurrently',
            HttpStatus.CONFLICT,
          );
        }
        await tx.session.update({
          where: { id: sessionId },
          data: {
            pendingUpdatePayload: nextState as unknown as Prisma.InputJsonValue,
          },
        });
      });
      state = nextState;
    };

    const rethrowStaleIfGateLost = (error: unknown): void => {
      const upstream = getUpstreamTicketingConflictCode(error);
      if (upstream === 'STALE_GATE_OWNER' || upstream === 'SESSION_UPDATE_GATE_CONFLICT') {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Session update gate ownership changed concurrently',
          HttpStatus.CONFLICT,
          { upstreamCode: upstream },
        );
      }
    };

    try {
      while (true) {
        assertOwned();

        switch (state.stage) {
          case 'PREPARED': {
            await this.ticketingClient.acquireSessionUpdateGate(sessionId, {
              operationId: state.operationId,
              fencingToken: state.ownerEpoch,
              expectedRevision: state.baseRevision,
            });
            needsGateOwnershipSync = false;
            assertOwned();
            await persistStage({ ...state, stage: 'GATE_ACQUIRED' });
            break;
          }

          case 'GATE_ACQUIRED': {
            if (needsGateOwnershipSync) {
              await this.ticketingClient.acquireSessionUpdateGate(sessionId, {
                operationId: state.operationId,
                fencingToken: state.ownerEpoch,
                expectedRevision: state.baseRevision,
              });
              needsGateOwnershipSync = false;
              assertOwned();
            }

            const batch = await this.ticketingClient.inspectSessionsInventoryBatch([sessionId]);
            assertOwned();
            const matching = batch.sessions.filter((item) => item.sessionId === sessionId);
            if (matching.length !== 1 || matching[0].totalSeats <= 0) {
              throw new AppException(
                ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
                'Ticketing Service returned incomplete or empty inventory summary for published session update',
                HttpStatus.SERVICE_UNAVAILABLE,
              );
            }
            const summary = matching[0];
            if (summary.soldSeats > 0 || summary.activeReservedSeats > 0) {
              await persistStage({
                ...state,
                stage: 'ABORTING',
                abortReason: {
                  code: 'SESSION_HAS_TICKET_ACTIVITY',
                  message:
                    'Cannot edit session because it has sold tickets or active reservations',
                  details: summary,
                },
              });
              break;
            }

            if (state.venueChanged) {
              try {
                const syncResult = await this.ticketingClient.syncSessionInventory(
                  [
                    {
                      sessionId,
                      seats: state.targetSeats!,
                      gateOperationId: state.operationId,
                      gateFencingToken: state.ownerEpoch,
                    },
                  ],
                  { shouldContinue: () => !heartbeat.isOwnershipLost() },
                );
                assertOwned();
                this.ticketingClient.assertAllSessionsSynced([sessionId], syncResult);
              } catch (error) {
                rethrowStaleIfGateLost(error);
                const upstream = getUpstreamTicketingConflictCode(error);
                if (upstream === 'INVENTORY_HISTORY_CONFLICT') {
                  await persistStage({
                    ...state,
                    stage: 'ABORTING',
                    abortReason: {
                      code: 'CONFLICT',
                      message:
                        error instanceof Error
                          ? error.message
                          : 'Target venue seat layout conflicts with existing ticket history',
                    },
                  });
                  break;
                }
                throw error;
              }
            }

            await persistStage({ ...state, stage: 'INVENTORY_SYNCED' });
            break;
          }

          case 'INVENTORY_SYNCED': {
            if (needsGateOwnershipSync) {
              await this.ticketingClient.acquireSessionUpdateGate(sessionId, {
                operationId: state.operationId,
                fencingToken: state.ownerEpoch,
                expectedRevision: state.baseRevision,
              });
              needsGateOwnershipSync = false;
              assertOwned();
            }

            const nextEmUpdatedState: SessionPendingUpdateRecord = {
              ...state,
              stage: 'EM_UPDATED',
            };
            try {
              await this.prisma.$transaction(async (tx) => {
                const event = await this.lockEventOrThrow(tx, tenantId, eventId);
                if (event.pendingOperation !== null) {
                  throw new AppException(
                    ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
                    `Event has a pending "${event.pendingOperation}" operation`,
                    HttpStatus.CONFLICT,
                  );
                }

                if (state.venueChanged) {
                  const orderedVenueIds = sortUniqueIds([
                    state.previous.venueId,
                    state.target.venueId,
                  ]);
                  const lockedVenues = new Map<string, LockedVenueRow>();
                  for (const venueId of orderedVenueIds) {
                    lockedVenues.set(venueId, await this.lockVenueOrThrow(tx, venueId));
                  }
                  await this.assertVenueSelectable(
                    tx,
                    tenantId,
                    lockedVenues.get(state.target.venueId)!,
                  );
                }

                if (state.target.timeSlotId !== state.previous.timeSlotId) {
                  const orderedSlotIds = sortUniqueIds([
                    state.previous.timeSlotId,
                    state.target.timeSlotId,
                  ]);
                  const lockedSlots = new Map<string, LockedTimeSlotRow>();
                  for (const slotId of orderedSlotIds) {
                    lockedSlots.set(slotId, await this.lockTimeSlotOrThrow(tx, slotId));
                  }
                  this.assertTimeSlotActive(lockedSlots.get(state.target.timeSlotId)!);
                }

                const session = await this.lockSessionOrThrow(tx, sessionId, eventId);
                if (
                  session.pending_operation !== 'UPDATE' ||
                  session.pending_operation_claim_token !== claimToken
                ) {
                  throw new AppException(
                    ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
                    'Session UPDATE claim ownership changed concurrently',
                    HttpStatus.CONFLICT,
                  );
                }
                if (event.status !== 'PUBLISHED' || session.status !== 'SCHEDULED') {
                  throw new AppException(
                    ERROR_CODES.SESSION_IMMUTABLE,
                    'Session or parent event status changed concurrently and is no longer editable',
                    HttpStatus.CONFLICT,
                  );
                }
                if (session.revision !== state.baseRevision) {
                  throw new AppException(
                    ERROR_CODES.CONFLICT,
                    'Session revision changed concurrently',
                    HttpStatus.CONFLICT,
                  );
                }

                const targetDate = dateStringToPrismaDate(state.target.sessionDate);
                const targetPrice = parseNonNegativeBigInt(state.target.ticketPrice);
                const updateData: Prisma.SessionUpdateInput = {
                  sessionDate: targetDate,
                  ticketPrice: targetPrice,
                  revision: state.targetRevision,
                  pendingUpdatePayload: nextEmUpdatedState as unknown as Prisma.InputJsonValue,
                };
                if (state.venueChanged) {
                  updateData.venue = { connect: { id: state.target.venueId } };
                }
                if (state.target.timeSlotId !== state.previous.timeSlotId) {
                  updateData.timeSlot = { connect: { id: state.target.timeSlotId } };
                }

                await tx.session.update({
                  where: { id: sessionId },
                  data: updateData,
                });
              });
              state = nextEmUpdatedState;
            } catch (error) {
              if (
                error instanceof AppException &&
                error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING
              ) {
                throw error;
              }

              let abortReason: SessionUpdateAbortReason | null = null;
              if (isUniqueConstraintError(error)) {
                abortReason = {
                  code: 'SESSION_SCHEDULE_CONFLICT',
                  message:
                    'Updated session conflicts with an existing session on the same date and time slot',
                };
              } else if (isCheckConstraintError(error)) {
                abortReason = {
                  code: 'VALIDATION_ERROR',
                  message: 'ticketPrice must not be negative',
                };
              } else if (
                error instanceof AppException &&
                ABORT_CODES_SET.has(error.code)
              ) {
                abortReason = {
                  code: error.code as SessionUpdateAbortCode,
                  message: error.message,
                  ...(error.details !== undefined ? { details: error.details } : {}),
                };
              }

              if (!abortReason) {
                throw error;
              }

              await persistStage({
                ...state,
                stage: state.venueChanged ? 'ROLLING_BACK_INVENTORY' : 'ABORTING',
                abortReason,
              });
            }
            break;
          }

          case 'ROLLING_BACK_INVENTORY': {
            if (needsGateOwnershipSync) {
              await this.ticketingClient.acquireSessionUpdateGate(sessionId, {
                operationId: state.operationId,
                fencingToken: state.ownerEpoch,
                expectedRevision: state.baseRevision,
              });
              needsGateOwnershipSync = false;
              assertOwned();
            }

            try {
              const syncResult = await this.ticketingClient.syncSessionInventory(
                [
                  {
                    sessionId,
                    seats: state.previousSeats!,
                    gateOperationId: state.operationId,
                    gateFencingToken: state.ownerEpoch,
                  },
                ],
                { shouldContinue: () => !heartbeat.isOwnershipLost() },
              );
              assertOwned();
              this.ticketingClient.assertAllSessionsSynced([sessionId], syncResult);
            } catch (error) {
              rethrowStaleIfGateLost(error);
              throw error;
            }

            await persistStage({ ...state, stage: 'ABORTING' });
            break;
          }

          case 'EM_UPDATED': {
            if (needsGateOwnershipSync) {
              await this.ticketingClient.acquireSessionUpdateGate(sessionId, {
                operationId: state.operationId,
                fencingToken: state.ownerEpoch,
                expectedRevision: state.baseRevision,
                alreadySyncedTargetRevision: state.targetRevision,
              });
              needsGateOwnershipSync = false;
              assertOwned();
            }

            try {
              await this.ticketingClient.syncSessionAcceptedRevision(sessionId, {
                operationId: state.operationId,
                fencingToken: state.ownerEpoch,
                expectedRevision: state.baseRevision,
                newRevision: state.targetRevision,
              });
              assertOwned();
            } catch (error) {
              rethrowStaleIfGateLost(error);
              throw error;
            }

            await persistStage({ ...state, stage: 'REVISION_SYNCED' });
            break;
          }

          case 'REVISION_SYNCED': {
            try {
              await this.ticketingClient.releaseSessionUpdateGate(sessionId, {
                operationId: state.operationId,
                fencingToken: state.ownerEpoch,
                expectedRevision: state.targetRevision,
              });
              assertOwned();
            } catch (error) {
              rethrowStaleIfGateLost(error);
              throw error;
            }

            return await this.prisma.$transaction(async (tx) => {
              const event = await this.lockEventOrThrow(tx, tenantId, eventId);
              const session = await this.lockSessionOrThrow(tx, sessionId, eventId);
              if (
                event.pendingOperation !== null ||
                session.pending_operation !== 'UPDATE' ||
                session.pending_operation_claim_token !== claimToken
              ) {
                throw new AppException(
                  ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
                  'Session UPDATE could not be finalized because state or ownership changed concurrently',
                  HttpStatus.CONFLICT,
                );
              }
              const updated = await tx.session.update({
                where: { id: sessionId },
                data: clearSessionPendingData(),
                include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
              });
              return mapSession(updated);
            });
          }

          case 'ABORTING': {
            try {
              await this.ticketingClient.releaseSessionUpdateGate(sessionId, {
                operationId: state.operationId,
                fencingToken: state.ownerEpoch,
                expectedRevision: state.baseRevision,
              });
              assertOwned();
            } catch (error) {
              rethrowStaleIfGateLost(error);
              throw error;
            }

            const cleared = await this.prisma.$transaction(async (tx) => {
              const event = await this.lockEventOrThrow(tx, tenantId, eventId);
              const session = await this.lockSessionOrThrow(tx, sessionId, eventId);
              if (
                event.pendingOperation !== null ||
                session.pending_operation !== 'UPDATE' ||
                session.pending_operation_claim_token !== claimToken
              ) {
                throw new AppException(
                  ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
                  'Session UPDATE abort could not be finalized because state or ownership changed concurrently',
                  HttpStatus.CONFLICT,
                );
              }
              const updated = await tx.session.update({
                where: { id: sessionId },
                data: clearSessionPendingData(),
                include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
              });
              return mapSession(updated);
            });

            if (!isReconcile && state.abortReason) {
              throw new AppException(
                ERROR_CODES[state.abortReason.code],
                state.abortReason.message,
                abortStatusForCode(state.abortReason.code),
                state.abortReason.details,
              );
            }
            return cleared;
          }
        }
      }
    } catch (error) {
      await heartbeat.stop();
      if (
        !heartbeat.isOwnershipLost() &&
        !(
          error instanceof AppException &&
          (error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING ||
            (state.stage === 'ABORTING' && ABORT_CODES_SET.has(error.code)))
        )
      ) {
        await this.recordSessionPendingFailure(sessionId, 'UPDATE', claimToken, error);
      }
      throw error;
    } finally {
      await heartbeat.stop();
    }
  }

  private async executeAndFinalizeInitInventory(
    tenantId: string,
    eventId: string,
    sessionId: string,
    claimToken: string,
    seats: TicketingSeatSnapshot[],
    sessionRevision = 1,
  ): Promise<SessionResponse> {
    const heartbeat = this.startSessionLeaseHeartbeat(
      sessionId,
      claimToken,
      'INIT_INVENTORY',
    );
    try {
      const syncResult = await this.ticketingClient.syncSessionInventory(
        [{ sessionId, sessionRevision, seats }],
        { shouldContinue: () => !heartbeat.isOwnershipLost() },
      );
      if (heartbeat.isOwnershipLost()) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Session inventory initialization lease ownership was lost while syncing',
          HttpStatus.CONFLICT,
        );
      }
      this.ticketingClient.assertAllSessionsSynced([sessionId], syncResult);
    } catch (error) {
      await heartbeat.stop();
      if (
        !heartbeat.isOwnershipLost() &&
        !(error instanceof AppException && error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING)
      ) {
        await this.recordSessionPendingFailure(sessionId, 'INIT_INVENTORY', claimToken, error);
      }
      throw error;
    } finally {
      await heartbeat.stop();
    }

    if (heartbeat.isOwnershipLost()) {
      throw new AppException(
        ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
        'Session inventory initialization could not be finalized because lease ownership was lost',
        HttpStatus.CONFLICT,
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const event = await this.lockEventOrThrow(tx, tenantId, eventId);
        const session = await this.lockSessionOrThrow(tx, sessionId, eventId);

        if (
          event.pendingOperation !== null ||
          session.pending_operation !== 'INIT_INVENTORY' ||
          session.pending_operation_claim_token !== claimToken
        ) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Session inventory initialization could not be finalized because state or ownership changed concurrently (status="${session.status}", pendingOperation="${session.pending_operation ?? 'none'}")`,
            HttpStatus.CONFLICT,
          );
        }

        const updated = await tx.session.update({
          where: { id: sessionId },
          data: clearSessionPendingData(),
          include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
        });
        return mapSession(updated);
      });
    } catch (error) {
      if (!(error instanceof AppException && error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING)) {
        await this.recordSessionPendingFailure(sessionId, 'INIT_INVENTORY', claimToken, error);
      }
      throw error;
    }
  }

  private async executeAndFinalizeSessionTransition(
    tenantId: string,
    eventId: string,
    sessionId: string,
    claimToken: string,
    targetStatus: 'CANCELLED' | 'COMPLETED',
    seatsSnapshot: TicketingSeatSnapshot[],
  ): Promise<SessionTransitionResponse> {
    const targetOp: SessionPendingOperation =
      targetStatus === 'CANCELLED' ? 'CANCEL' : 'COMPLETE';
    const closeReason =
      targetStatus === 'CANCELLED' ? 'SESSION_CANCELLED' : 'SESSION_COMPLETED';

    const heartbeat = this.startSessionLeaseHeartbeat(sessionId, claimToken, targetOp);
    try {
      if (targetStatus === 'CANCELLED') {
        const inventory = await this.ticketingClient.inspectSessionInventory(sessionId);
        if (heartbeat.isOwnershipLost()) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Session "${targetOp}" lease ownership was lost while inspecting ticket activity`,
            HttpStatus.CONFLICT,
          );
        }
        if (inventory.soldSeats > 0 || inventory.activeReservedSeats > 0) {
          await heartbeat.stop();
          await this.clearSessionPendingClaim(sessionId, targetOp, claimToken);
          throw new AppException(
            ERROR_CODES.SESSION_HAS_TICKET_ACTIVITY,
            'Cannot cancel session because it has sold tickets or active reservations',
            HttpStatus.CONFLICT,
            inventory,
          );
        }
      }

      await this.ticketingClient.closeSessionSales(
        [{ sessionId, seats: seatsSnapshot }],
        closeReason,
        { shouldContinue: () => !heartbeat.isOwnershipLost() },
      );
      if (heartbeat.isOwnershipLost()) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Session "${targetOp}" lease ownership was lost while closing sales`,
          HttpStatus.CONFLICT,
        );
      }
    } catch (error) {
      await heartbeat.stop();
      if (
        !heartbeat.isOwnershipLost() &&
        !(
          error instanceof AppException &&
          (error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING ||
            error.code === ERROR_CODES.SESSION_HAS_TICKET_ACTIVITY)
        )
      ) {
        await this.recordSessionPendingFailure(sessionId, targetOp, claimToken, error);
      }
      throw error;
    } finally {
      await heartbeat.stop();
    }

    if (heartbeat.isOwnershipLost()) {
      throw new AppException(
        ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
        `Session "${targetOp}" could not be finalized because lease ownership was lost`,
        HttpStatus.CONFLICT,
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const event = await this.lockEventOrThrow(tx, tenantId, eventId);
        const session = await this.lockSessionOrThrow(tx, sessionId, eventId);

        if (
          session.pending_operation !== targetOp ||
          session.status !== 'SCHEDULED' ||
          session.pending_operation_claim_token !== claimToken
        ) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Session transition could not be finalized because state or ownership changed concurrently (status="${session.status}", pendingOperation="${session.pending_operation ?? 'none'}")`,
            HttpStatus.CONFLICT,
          );
        }

        const updatedSession = await tx.session.update({
          where: { id: sessionId },
          data: {
            status: targetStatus,
            ...clearSessionPendingData(),
          },
          include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
        });

        let eventStatus: EventStatus = event.status;
        if (event.pendingOperation === null) {
          const siblings = await tx.session.findMany({
            where: { eventId: event.id },
            select: { status: true },
          });
          const nextEventStatus = computeEventAggregateStatus(
            siblings.map((s) => s.status),
          );
          if (nextEventStatus !== event.status) {
            await tx.event.update({
              where: { id: event.id },
              data: { status: nextEventStatus },
            });
            eventStatus = nextEventStatus;
          }
        }

        return {
          session: mapSession(updatedSession),
          eventStatus,
        };
      });
    } catch (error) {
      if (!(error instanceof AppException && error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING)) {
        await this.recordSessionPendingFailure(sessionId, targetOp, claimToken, error);
      }
      throw error;
    }
  }

  private async recordSessionPendingFailure(
    sessionId: string,
    expectedOp: SessionPendingOperation,
    claimToken: string,
    error: unknown,
  ): Promise<void> {
    const sanitized = sanitizeErrorMessage(error);
    try {
      await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<
          Array<{
            pending_operation: string | null;
            pending_operation_attempts: number;
            pending_operation_claim_token: string | null;
          }>
        >`
          SELECT pending_operation, pending_operation_attempts, pending_operation_claim_token
          FROM sessions
          WHERE id = ${sessionId}::uuid
          FOR UPDATE
        `;
        const row = locked[0];
        if (
          !row ||
          row.pending_operation !== expectedOp ||
          row.pending_operation_claim_token !== claimToken
        ) {
          return;
        }
        const nextAttempts = (row.pending_operation_attempts ?? 0) + 1;
        const backoffMs = computeLifecycleBackoffMs(nextAttempts);
        await tx.session.update({
          where: { id: sessionId },
          data: {
            pendingOperationAttempts: nextAttempts,
            pendingOperationNextRetryAt: new Date(Date.now() + backoffMs),
            pendingOperationLastError: sanitized,
            pendingOperationClaimToken: null,
            pendingOperationLeaseExpiresAt: null,
          },
        });
      });
    } catch {
      // Best-effort durable error recording; original error still surfaces.
    }
  }

  private async clearSessionPendingClaim(
    sessionId: string,
    expectedOp: SessionPendingOperation,
    claimToken: string,
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<
          Array<{
            pending_operation: string | null;
            pending_operation_claim_token: string | null;
          }>
        >`
          SELECT pending_operation, pending_operation_claim_token
          FROM sessions
          WHERE id = ${sessionId}::uuid
          FOR UPDATE
        `;
        const row = locked[0];
        if (
          !row ||
          row.pending_operation !== expectedOp ||
          row.pending_operation_claim_token !== claimToken
        ) {
          return;
        }
        await tx.session.update({
          where: { id: sessionId },
          data: clearSessionPendingData(),
        });
      });
    } catch {
      // Best-effort cleanup; original conflict error still surfaces.
    }
  }

  private async lockEventOrThrow(
    tx: Prisma.TransactionClient,
    tenantId: string,
    eventId: string,
  ): Promise<LockedEventRow> {
    const locked = await tx.$queryRaw<
      Array<{
        id: string;
        tenant_id: string;
        status: EventStatus;
        pending_operation: string | null;
      }>
    >`
      SELECT id, tenant_id, status, pending_operation
      FROM events
      WHERE id = ${eventId}::uuid AND tenant_id = ${tenantId}::uuid
      FOR UPDATE
    `;

    const row = locked[0];
    if (!row) {
      throw new AppException(
        ERROR_CODES.EVENT_NOT_FOUND,
        'Event not found',
        HttpStatus.NOT_FOUND,
      );
    }

    return {
      id: row.id,
      tenantId: row.tenant_id,
      status: row.status,
      pendingOperation: row.pending_operation,
    };
  }

  private async lockVenueOrThrow(
    tx: Prisma.TransactionClient,
    venueId: string,
  ): Promise<LockedVenueRow> {
    const locked = await tx.$queryRaw<LockedVenueRow[]>`
      SELECT id, tenant_id, is_catalog, is_active FROM venues WHERE id = ${venueId}::uuid FOR UPDATE
    `;
    const venue = locked[0];
    if (!venue) {
      throw new AppException(
        ERROR_CODES.VENUE_NOT_FOUND,
        'Venue not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return venue;
  }

  private async assertVenueSelectable(
    tx: Prisma.TransactionClient,
    tenantId: string,
    venue: LockedVenueRow,
  ): Promise<void> {
    const isOwnVenue = !venue.is_catalog && venue.tenant_id === tenantId;
    const isCatalog = venue.is_catalog;
    if (!isOwnVenue && !isCatalog) {
      throw new AppException(
        ERROR_CODES.VENUE_NOT_FOUND,
        'Venue not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!venue.is_active) {
      throw new AppException(
        ERROR_CODES.VENUE_INACTIVE,
        'Inactive venues cannot be selected for new sessions',
        HttpStatus.CONFLICT,
      );
    }

    const seatCount = await tx.seat.count({ where: { venueId: venue.id } });
    if (seatCount === 0) {
      throw new AppException(
        ERROR_CODES.VENUE_NO_SEATS,
        'Venue must contain at least one physical seat before scheduling a session',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (seatCount > MAX_SEATS_PER_SESSION) {
      throw new AppException(
        ERROR_CODES.INVALID_SEAT_LAYOUT,
        `Venue exceeds the maximum supported limit of ${MAX_SEATS_PER_SESSION} seats per session`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  private async lockTimeSlotOrThrow(
    tx: Prisma.TransactionClient,
    timeSlotId: string,
  ): Promise<LockedTimeSlotRow> {
    const locked = await tx.$queryRaw<LockedTimeSlotRow[]>`
      SELECT id, is_active FROM time_slots WHERE id = ${timeSlotId}::uuid FOR UPDATE
    `;
    const slot = locked[0];
    if (!slot) {
      throw new AppException(
        ERROR_CODES.TIME_SLOT_NOT_FOUND,
        'TimeSlot not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return slot;
  }

  private assertTimeSlotActive(slot: LockedTimeSlotRow): void {
    if (!slot.is_active) {
      throw new AppException(
        ERROR_CODES.TIME_SLOT_INACTIVE,
        'Inactive time slots cannot be selected for sessions',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  private async lockSessionOrThrow(
    tx: Prisma.TransactionClient,
    sessionId: string,
    eventId: string,
  ): Promise<LockedSessionRow> {
    const locked = await tx.$queryRaw<LockedSessionRow[]>`
      SELECT
        id,
        event_id,
        venue_id,
        time_slot_id,
        session_date,
        ticket_price,
        status,
        revision,
        pending_operation,
        pending_operation_attempts,
        pending_operation_claim_token,
        pending_operation_lease_expires_at,
        pending_update_payload
      FROM sessions
      WHERE id = ${sessionId}::uuid AND event_id = ${eventId}::uuid
      FOR UPDATE
    `;
    const row = locked[0];
    if (!row) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_FOUND,
        'Session not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return {
      ...row,
      pending_operation_claim_token: row.pending_operation_claim_token ?? null,
      pending_operation_lease_expires_at: row.pending_operation_lease_expires_at ?? null,
      pending_update_payload: row.pending_update_payload ?? null,
    };
  }

  private async loadVenueSeatSnapshots(
    tx: Prisma.TransactionClient,
    venueId: string,
  ): Promise<TicketingSeatSnapshot[]> {
    const seats = await tx.seat.findMany({
      where: { venueId },
      select: { id: true, rowLabel: true, seatNumber: true },
      orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }],
    });
    return seats.map((seat) => ({
      seatId: seat.id,
      rowLabel: seat.rowLabel,
      seatNumber: seat.seatNumber,
    }));
  }
}

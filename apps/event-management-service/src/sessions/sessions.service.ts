import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { EventStatus, Prisma, SessionStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  LIFECYCLE_LEASE_RENEW_INTERVAL_MS,
  LIFECYCLE_LEASE_SECONDS,
  MAX_SEATS_PER_SESSION,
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
  status: SessionStatus;
  pending_operation: string | null;
  pending_operation_attempts: number;
  pending_operation_claim_token: string | null;
  pending_operation_lease_expires_at: Date | null;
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
      | { kind: 'PENDING_INIT'; sessionId: string; claimToken: string; seats: TicketingSeatSnapshot[] };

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
        return { kind: 'PENDING_INIT' as const, sessionId, claimToken: claimToken!, seats };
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
    );
  }

  /**
   * Updates a session using strict lock ordering:
   * Event -> Venue(s) sorted by UUID -> TimeSlot(s) sorted by UUID -> Session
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

    try {
      return await this.prisma.$transaction(async (tx) => {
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
        if (event.status !== 'DRAFT') {
          throw new AppException(
            ERROR_CODES.SESSION_IMMUTABLE,
            'Sessions can only be modified while the parent event is DRAFT and the session is SCHEDULED',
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
            'Sessions can only be modified while the parent event is DRAFT and the session is SCHEDULED',
            HttpStatus.CONFLICT,
          );
        }

        const data: Prisma.SessionUpdateInput = {};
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
        return mapSession(updated);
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
   * ('INIT_INVENTORY', 'CANCEL', or 'COMPLETE'). Safe to retry across restarts.
   */
  async reconcilePendingSession(sessionId: string): Promise<boolean> {
    const claim = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          event_id: string;
          venue_id: string;
          status: SessionStatus;
          pending_operation: string | null;
        }>
      >`
        SELECT id, event_id, venue_id, status, pending_operation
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

      const event = await tx.event.findUnique({
        where: { id: row.event_id },
        select: { tenantId: true, pendingOperation: true },
      });
      if (!event || event.pendingOperation !== null) {
        return null;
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
        operation: row.pending_operation as SessionPendingOperation,
        seats,
      };
    });

    if (!claim) {
      return false;
    }

    if (claim.operation === 'INIT_INVENTORY') {
      await this.executeAndFinalizeInitInventory(
        claim.tenantId,
        claim.eventId,
        claim.sessionId,
        claim.claimToken,
        claim.seats,
      );
      return true;
    }

    const targetStatus: 'CANCELLED' | 'COMPLETED' =
      claim.operation === 'CANCEL' ? 'CANCELLED' : 'COMPLETED';
    await this.executeAndFinalizeSessionTransition(
      claim.tenantId,
      claim.eventId,
      claim.sessionId,
      claim.claimToken,
      targetStatus,
      claim.seats,
    );
    return true;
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

  private async executeAndFinalizeInitInventory(
    tenantId: string,
    eventId: string,
    sessionId: string,
    claimToken: string,
    seats: TicketingSeatSnapshot[],
  ): Promise<SessionResponse> {
    const heartbeat = this.startSessionLeaseHeartbeat(
      sessionId,
      claimToken,
      'INIT_INVENTORY',
    );
    try {
      const syncResult = await this.ticketingClient.syncSessionInventory(
        [{ sessionId, seats }],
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
        status,
        pending_operation,
        pending_operation_attempts,
        pending_operation_claim_token,
        pending_operation_lease_expires_at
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

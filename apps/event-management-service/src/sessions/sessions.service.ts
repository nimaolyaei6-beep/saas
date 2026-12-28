import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { EventStatus, Prisma, SessionStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import {
  computeEventAggregateStatus,
  sortUniqueIds,
} from '../common/utils/event-lifecycle.util.js';
import {
  isCheckConstraintError,
  isUniqueConstraintError,
} from '../common/utils/prisma-error.util.js';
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
import type { CreateSessionDto, UpdateSessionDto } from './dto/session.dto.js';

export interface SessionResponse {
  id: string;
  eventId: string;
  venueId: string;
  timeSlotId: string;
  sessionDate: string;
  ticketPrice: string;
  status: SessionStatus;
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

function mapSession(session: {
  id: string;
  eventId: string;
  venueId: string;
  timeSlotId: string;
  sessionDate: Date;
  ticketPrice: bigint;
  status: SessionStatus;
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
          },
        },
        venue: {
          select: {
            id: true,
            name: true,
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

    return {
      sessionId: session.id,
      eventId: session.event.id,
      tenantId: session.event.tenantId,
      eventTitle: session.event.title,
      eventCategory: session.event.category,
      ticketPrice: session.ticketPrice.toString(),
      eventStatus: session.event.status,
      sessionStatus: session.status,
      venueId: session.venue.id,
      venueName: session.venue.name,
      timeSlotId: session.timeSlot.id,
      slotDate: formatDateOnly(session.sessionDate),
      startTime: formatTimeToHHMM(session.timeSlot.startsAt),
      endTime: formatTimeToHHMM(session.timeSlot.endsAt),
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
   * Preserves existing policy permitting session creation on DRAFT and PUBLISHED events.
   */
  async createSession(
    tenantId: string,
    eventId: string,
    dto: CreateSessionDto,
  ): Promise<SessionResponse> {
    const sessionDate = dateStringToPrismaDate(dto.sessionDate);
    const ticketPrice = parseNonNegativeBigInt(dto.ticketPrice);
    const sessionId = randomUUID();
    let syncSent = false;
    let syncedSeats: TicketingSeatSnapshot[] = [];

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          // Lock order #2: parent Event row
          const event = await this.lockEventOrThrow(tx, tenantId, eventId);
          if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
            throw new AppException(
              ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
              `Cannot schedule sessions for an event in terminal status "${event.status}"`,
              HttpStatus.CONFLICT,
            );
          }

          // Lock order #3: Venue row
          const venue = await this.lockVenueOrThrow(tx, dto.venueId);
          await this.assertVenueSelectable(tx, tenantId, venue);

          // Lock order #4: TimeSlot row
          const timeSlot = await this.lockTimeSlotOrThrow(tx, dto.timeSlotId);
          this.assertTimeSlotActive(timeSlot);

          const created = await tx.session.create({
            data: {
              id: sessionId,
              eventId: event.id,
              venueId: dto.venueId,
              timeSlotId: dto.timeSlotId,
              sessionDate,
              ticketPrice,
              status: 'SCHEDULED',
            },
            include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
          });

          if (event.status === 'PUBLISHED') {
            syncedSeats = await this.loadVenueSeatSnapshots(tx, dto.venueId);
            syncSent = true;
            await this.ticketingClient.syncSessionInventory([
              {
                sessionId,
                seats: syncedSeats,
              },
            ]);
          }

          return mapSession(created);
        },
        { timeout: 15_000 },
      );
    } catch (error) {
      if (syncSent) {
        try {
          const persisted = await this.prisma.session.findUnique({
            where: { id: sessionId },
            select: { id: true },
          });
          if (!persisted) {
            await this.ticketingClient.retireSessionInventory(
              sessionId,
              syncedSeats,
              'SESSION_NOT_COMMITTED',
            );
          }
        } catch (cleanupError) {
          this.logger.error(
            `Unresolved Ticketing inventory cleanup for session ${sessionId}: ${
              cleanupError instanceof Error ? cleanupError.message : 'unknown error'
            }`,
          );
        }
      }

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

        // Lock order #2: parent Event row
        const event = await this.lockEventOrThrow(tx, tenantId, ref.eventId);
        if (event.status !== 'DRAFT') {
          throw new AppException(
            ERROR_CODES.SESSION_IMMUTABLE,
            'Sessions can only be modified while the parent event is DRAFT and the session is SCHEDULED',
            HttpStatus.CONFLICT,
          );
        }

        // Re-read current venue/timeSlot references under the Event lock so we lock
        // old and new resources deterministically by UUID.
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

        // Lock order #5: Session row
        const session = await this.lockSessionOrThrow(tx, sessionId, event.id);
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

      // Lock order #2: parent Event row
      const event = await this.lockEventOrThrow(tx, tenantId, ref.eventId);
      if (event.status !== 'DRAFT') {
        throw new AppException(
          ERROR_CODES.SESSION_IMMUTABLE,
          'Sessions of non-DRAFT events cannot be deleted; cancel the session instead to preserve history',
          HttpStatus.CONFLICT,
        );
      }

      // Lock order #5: Session row
      const session = await this.lockSessionOrThrow(tx, sessionId, event.id);
      const snapshot = await this.loadVenueSeatSnapshots(tx, session.venue_id);
      await tx.session.delete({ where: { id: sessionId } });
      return snapshot;
    });

    try {
      await this.ticketingClient.retireSessionInventory(
        sessionId,
        seatsSnapshot,
        'SESSION_DELETED',
      );
    } catch (error) {
      this.logger.warn(
        `Deleted draft session ${sessionId}, but Ticketing inventory retirement is pending: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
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
   * Transitions a single Session independently while holding:
   * 1. Parent Event row lock (FOR UPDATE)
   * 2. Target Session row lock (FOR UPDATE)
   *
   * Operational transitions are rejected on DRAFT, CANCELLED, and COMPLETED events.
   * Recalculates parent Event status via the single shared aggregate rule.
   */
  private async transitionSession(
    tenantId: string,
    sessionId: string,
    targetStatus: 'CANCELLED' | 'COMPLETED',
  ): Promise<SessionTransitionResponse> {
    return this.prisma.$transaction(
      async (tx) => {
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

        // Lock order #2: parent Event row
        const event = await this.lockEventOrThrow(tx, tenantId, ref.eventId);
        if (event.status !== 'PUBLISHED') {
          throw new AppException(
            ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
            `Operational session transitions are only allowed on PUBLISHED events (current event status: "${event.status}")`,
            HttpStatus.CONFLICT,
          );
        }

        // Lock order #5: target Session row
        const session = await this.lockSessionOrThrow(tx, sessionId, event.id);
        if (session.status !== 'SCHEDULED') {
          throw new AppException(
            ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
            `Session in terminal status "${session.status}" cannot transition to "${targetStatus}"`,
            HttpStatus.CONFLICT,
          );
        }

        const seatsSnapshot = await this.loadVenueSeatSnapshots(tx, session.venue_id);
        await this.ticketingClient.closeSessionSales(
          [{ sessionId, seats: seatsSnapshot }],
          targetStatus === 'CANCELLED' ? 'SESSION_CANCELLED' : 'SESSION_COMPLETED',
        );

        const updatedSession = await tx.session.update({
          where: { id: sessionId },
          data: { status: targetStatus },
          include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
        });

        const siblings = await tx.session.findMany({
          where: { eventId: event.id },
          select: { status: true },
        });
        const nextEventStatus = computeEventAggregateStatus(
          siblings.map((s) => s.status),
        );
        let eventStatus: EventStatus = event.status;
        if (nextEventStatus !== event.status) {
          await tx.event.update({
            where: { id: event.id },
            data: { status: nextEventStatus },
          });
          eventStatus = nextEventStatus;
        }

        return {
          session: mapSession(updatedSession),
          eventStatus,
        };
      },
      { timeout: 15_000 },
    );
  }

  private async lockEventOrThrow(
    tx: Prisma.TransactionClient,
    tenantId: string,
    eventId: string,
  ): Promise<{ id: string; tenantId: string; status: EventStatus }> {
    const locked = await tx.$queryRaw<
      Array<{ id: string; tenant_id: string; status: EventStatus }>
    >`SELECT id, tenant_id, status FROM events WHERE id = ${eventId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`;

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
      SELECT id, event_id, venue_id, time_slot_id, status FROM sessions WHERE id = ${sessionId}::uuid AND event_id = ${eventId}::uuid FOR UPDATE
    `;
    const row = locked[0];
    if (!row) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_FOUND,
        'Session not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return row;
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

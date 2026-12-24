import { HttpStatus, Injectable } from '@nestjs/common';
import type { EventStatus, Prisma, SessionStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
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
  constructor(private readonly prisma: PrismaService) {}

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

  async createSession(
    tenantId: string,
    eventId: string,
    dto: CreateSessionDto,
  ): Promise<SessionResponse> {
    const sessionDate = dateStringToPrismaDate(dto.sessionDate);
    const ticketPrice = parseNonNegativeBigInt(dto.ticketPrice);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const event = await tx.event.findFirst({
          where: { id: eventId, tenantId },
          select: { id: true, status: true },
        });
        if (!event) {
          throw new AppException(
            ERROR_CODES.EVENT_NOT_FOUND,
            'Event not found',
            HttpStatus.NOT_FOUND,
          );
        }
        if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
          throw new AppException(
            ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
            `Cannot schedule sessions for an event in terminal status "${event.status}"`,
            HttpStatus.CONFLICT,
          );
        }

        // Lock the venue row to serialize session creation against venue/seat edits
        await this.assertVenueSelectableLocked(tx, tenantId, dto.venueId);
        await this.assertTimeSlotActive(tx, dto.timeSlotId);

        const created = await tx.session.create({
          data: {
            eventId: event.id,
            venueId: dto.venueId,
            timeSlotId: dto.timeSlotId,
            sessionDate,
            ticketPrice,
            status: 'SCHEDULED',
          },
          include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
        });

        return mapSession(created);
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
  }

  async updateSession(
    tenantId: string,
    sessionId: string,
    dto: UpdateSessionDto,
  ): Promise<SessionResponse> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.session.findFirst({
          where: { id: sessionId, event: { tenantId } },
          include: { event: { select: { status: true } } },
        });
        if (!existing) {
          throw new AppException(
            ERROR_CODES.SESSION_NOT_FOUND,
            'Session not found',
            HttpStatus.NOT_FOUND,
          );
        }
        if (existing.event.status !== 'DRAFT' || existing.status !== 'SCHEDULED') {
          throw new AppException(
            ERROR_CODES.SESSION_IMMUTABLE,
            'Sessions can only be modified while the parent event is DRAFT and the session is SCHEDULED',
            HttpStatus.CONFLICT,
          );
        }

        const data: Prisma.SessionUpdateInput = {};
        if (dto.venueId !== undefined && dto.venueId !== existing.venueId) {
          await this.assertVenueSelectableLocked(tx, tenantId, dto.venueId);
          data.venue = { connect: { id: dto.venueId } };
        }
        if (dto.timeSlotId !== undefined && dto.timeSlotId !== existing.timeSlotId) {
          await this.assertTimeSlotActive(tx, dto.timeSlotId);
          data.timeSlot = { connect: { id: dto.timeSlotId } };
        }
        if (dto.sessionDate !== undefined) {
          data.sessionDate = dateStringToPrismaDate(dto.sessionDate);
        }
        if (dto.ticketPrice !== undefined) {
          data.ticketPrice = parseNonNegativeBigInt(dto.ticketPrice);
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
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.session.findFirst({
        where: { id: sessionId, event: { tenantId } },
        include: { event: { select: { status: true } } },
      });
      if (!existing) {
        throw new AppException(
          ERROR_CODES.SESSION_NOT_FOUND,
          'Session not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (existing.event.status !== 'DRAFT') {
        throw new AppException(
          ERROR_CODES.SESSION_IMMUTABLE,
          'Sessions of non-DRAFT events cannot be deleted; cancel the session instead to preserve history',
          HttpStatus.CONFLICT,
        );
      }
      await tx.session.delete({ where: { id: sessionId } });
    });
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

  private async transitionSession(
    tenantId: string,
    sessionId: string,
    targetStatus: 'CANCELLED' | 'COMPLETED',
  ): Promise<SessionTransitionResponse> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.session.findFirst({
        where: { id: sessionId, event: { tenantId } },
        include: { event: { select: { id: true, status: true } } },
      });
      if (!existing) {
        throw new AppException(
          ERROR_CODES.SESSION_NOT_FOUND,
          'Session not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (existing.status !== 'SCHEDULED') {
        throw new AppException(
          ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
          `Session in terminal status "${existing.status}" cannot transition to "${targetStatus}"`,
          HttpStatus.CONFLICT,
        );
      }

      const updatedSession = await tx.session.update({
        where: { id: sessionId },
        data: { status: targetStatus },
        include: { timeSlot: { select: { startsAt: true, endsAt: true } } },
      });

      let eventStatus = existing.event.status;
      if (existing.event.status === 'PUBLISHED') {
        const siblings = await tx.session.findMany({
          where: { eventId: existing.event.id },
          select: { status: true },
        });
        const anyScheduled = siblings.some((s) => s.status === 'SCHEDULED');
        if (!anyScheduled && siblings.length > 0) {
          const allCancelled = siblings.every((s) => s.status === 'CANCELLED');
          const nextEventStatus: EventStatus = allCancelled ? 'CANCELLED' : 'COMPLETED';
          await tx.event.update({
            where: { id: existing.event.id },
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
  }

  private async assertVenueSelectableLocked(
    tx: Prisma.TransactionClient,
    tenantId: string,
    venueId: string,
  ): Promise<void> {
    const locked = await tx.$queryRaw<
      Array<{ id: string; tenant_id: string | null; is_catalog: boolean; is_active: boolean }>
    >`SELECT id, tenant_id, is_catalog, is_active FROM venues WHERE id = ${venueId}::uuid FOR UPDATE`;

    const venue = locked[0];
    if (!venue) {
      throw new AppException(
        ERROR_CODES.VENUE_NOT_FOUND,
        'Venue not found',
        HttpStatus.NOT_FOUND,
      );
    }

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

  private async assertTimeSlotActive(
    tx: Prisma.TransactionClient,
    timeSlotId: string,
  ): Promise<void> {
    const slot = await tx.timeSlot.findUnique({
      where: { id: timeSlotId },
      select: { id: true, isActive: true },
    });
    if (!slot) {
      throw new AppException(
        ERROR_CODES.TIME_SLOT_NOT_FOUND,
        'TimeSlot not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!slot.isActive) {
      throw new AppException(
        ERROR_CODES.TIME_SLOT_INACTIVE,
        'Inactive time slots cannot be selected for sessions',
        HttpStatus.BAD_REQUEST,
      );
    }
  }
}

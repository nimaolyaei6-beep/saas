import { HttpStatus, Injectable } from '@nestjs/common';
import type { EventStatus, Prisma } from '../../generated/prisma/client.js';
import type { VerifiedTenantContext } from '../auth/jwt.types.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { isValidEventCategory } from '../common/constants/event-categories.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { computeEventAggregateStatus } from '../common/utils/event-lifecycle.util.js';
import {
  formatDateOnly,
  formatTimeToHHMM,
} from '../common/utils/time-format.util.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  TicketingClientService,
  type TicketingSeatSnapshot,
} from '../ticketing-client/ticketing-client.service.js';
import type { CreateEventDto, UpdateEventDto } from './dto/event.dto.js';
import type { PublicEventQueryDto } from './dto/public-event-query.dto.js';

export interface EventResponse {
  id: string;
  tenantId: string;
  title: string;
  description: string | null;
  category: string;
  status: EventStatus;
  startsAtDate: string | null;
  endsAtDate: string | null;
  sessionCount: number;
  createdAt: Date;
  updatedAt: Date;
}

function validateTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    throw new AppException(
      ERROR_CODES.VALIDATION_ERROR,
      'Event title must not be empty or whitespace',
      HttpStatus.BAD_REQUEST,
    );
  }
  return trimmed;
}

function validateCategory(category: string): string {
  const trimmed = category.trim().toUpperCase();
  if (!isValidEventCategory(trimmed)) {
    throw new AppException(
      ERROR_CODES.INVALID_EVENT_CATEGORY,
      `Invalid event category "${category}"`,
      HttpStatus.BAD_REQUEST,
    );
  }
  return trimmed;
}

function mapEvent(event: {
  id: string;
  tenantId: string;
  title: string;
  description: string | null;
  category: string;
  status: EventStatus;
  createdAt: Date;
  updatedAt: Date;
  sessions?: Array<{ sessionDate: Date }>;
}): EventResponse {
  const dates = (event.sessions ?? [])
    .map((s) => formatDateOnly(s.sessionDate))
    .sort();

  return {
    id: event.id,
    tenantId: event.tenantId,
    title: event.title,
    description: event.description,
    category: event.category,
    status: event.status,
    startsAtDate: dates.length > 0 ? dates[0] : null,
    endsAtDate: dates.length > 0 ? dates[dates.length - 1] : null,
    sessionCount: event.sessions?.length ?? 0,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ticketingClient: TicketingClientService,
  ) {}

  async listPublishedEvents(query: PublicEventQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Prisma.EventWhereInput = {
      status: 'PUBLISHED',
      ...(query.category ? { category: query.category } : {}),
    };

    const [events, total] = await this.prisma.$transaction([
      this.prisma.event.findMany({
        where,
        include: {
          sessions: {
            where: { status: 'SCHEDULED' },
            select: { sessionDate: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.event.count({ where }),
    ]);

    return {
      items: events.map(mapEvent),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async getPublishedEvent(eventId: string): Promise<EventResponse> {
    const event = await this.prisma.event.findFirst({
      where: { id: eventId, status: 'PUBLISHED' },
      include: {
        sessions: {
          where: { status: 'SCHEDULED' },
          select: { sessionDate: true },
        },
      },
    });
    if (!event) {
      throw new AppException(
        ERROR_CODES.EVENT_NOT_FOUND,
        'Published event not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return mapEvent(event);
  }

  async listPublishedEventSessions(eventId: string) {
    const event = await this.prisma.event.findFirst({
      where: { id: eventId, status: 'PUBLISHED' },
      select: { id: true },
    });
    if (!event) {
      throw new AppException(
        ERROR_CODES.EVENT_NOT_FOUND,
        'Published event not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const sessions = await this.prisma.session.findMany({
      where: { eventId, status: 'SCHEDULED' },
      include: {
        venue: { select: { id: true, name: true } },
        timeSlot: { select: { id: true, startsAt: true, endsAt: true } },
      },
      orderBy: [{ sessionDate: 'asc' }, { timeSlot: { startsAt: 'asc' } }],
    });

    return sessions.map((session) => ({
      id: session.id,
      eventId: session.eventId,
      venueId: session.venueId,
      venueName: session.venue.name,
      timeSlotId: session.timeSlotId,
      slotDate: formatDateOnly(session.sessionDate),
      startTime: formatTimeToHHMM(session.timeSlot.startsAt),
      endTime: formatTimeToHHMM(session.timeSlot.endsAt),
      ticketPrice: session.ticketPrice.toString(),
      status: session.status,
    }));
  }

  async listTenantEvents(tenantId: string): Promise<EventResponse[]> {
    const events = await this.prisma.event.findMany({
      where: { tenantId },
      include: { sessions: { select: { sessionDate: true } } },
      orderBy: [{ createdAt: 'desc' }],
    });
    return events.map(mapEvent);
  }

  async createEvent(tenantId: string, dto: CreateEventDto): Promise<EventResponse> {
    const title = validateTitle(dto.title);
    const category = validateCategory(dto.category);

    const created = await this.prisma.event.create({
      data: {
        tenantId,
        title,
        description: dto.description?.trim() ?? null,
        category,
        status: 'DRAFT',
      },
      include: { sessions: { select: { sessionDate: true } } },
    });

    return mapEvent(created);
  }

  async getEvent(tenantId: string, eventId: string): Promise<EventResponse> {
    const event = await this.prisma.event.findFirst({
      where: { id: eventId, tenantId },
      include: { sessions: { select: { sessionDate: true } } },
    });
    if (!event) {
      throw new AppException(
        ERROR_CODES.EVENT_NOT_FOUND,
        'Event not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return mapEvent(event);
  }

  async updateEvent(
    tenantId: string,
    eventId: string,
    dto: UpdateEventDto,
  ): Promise<EventResponse> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.lockEventOrThrow(tx, tenantId, eventId);
      if (existing.status !== 'DRAFT') {
        throw new AppException(
          ERROR_CODES.EVENT_NOT_EDITABLE,
          'Only DRAFT events can be edited',
          HttpStatus.CONFLICT,
        );
      }

      const data: Prisma.EventUpdateInput = {};
      if (dto.title !== undefined) data.title = validateTitle(dto.title);
      if (dto.category !== undefined) data.category = validateCategory(dto.category);
      if (dto.description !== undefined) {
        data.description = dto.description === null ? null : dto.description.trim();
      }

      const updated = await tx.event.update({
        where: { id: eventId },
        data,
        include: { sessions: { select: { sessionDate: true } } },
      });
      return mapEvent(updated);
    });
  }

  async deleteEvent(tenantId: string, eventId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await this.lockEventOrThrow(tx, tenantId, eventId);
      if (existing.status !== 'DRAFT') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          'Only DRAFT events can be deleted; published, cancelled, and completed event history must be preserved',
          HttpStatus.CONFLICT,
        );
      }

      const sessionCount = await tx.session.count({ where: { eventId } });
      if (sessionCount > 0) {
        throw new AppException(
          ERROR_CODES.EVENT_HAS_SESSIONS,
          'Cannot delete a DRAFT event that has associated sessions',
          HttpStatus.CONFLICT,
        );
      }

      await tx.event.delete({ where: { id: eventId } });
    });
  }

  /**
   * Publishes a DRAFT event using strict lock ordering:
   * 1. Tenant-scoped PostgreSQL advisory lock (serializes quota checks across different events)
   * 2. Event row lock (SELECT ... FOR UPDATE)
   */
  async publishEvent(
    tenantId: string,
    eventId: string,
    tenantContext: VerifiedTenantContext,
  ): Promise<EventResponse> {
    if (tenantContext.subscriptionStatus !== 'ACTIVE') {
      throw new AppException(
        ERROR_CODES.SUBSCRIPTION_INACTIVE,
        'An active subscription is required to publish events',
        HttpStatus.FORBIDDEN,
      );
    }

    const maxActiveEvents = tenantContext.maxActiveEvents;
    if (
      typeof maxActiveEvents !== 'number' ||
      !Number.isInteger(maxActiveEvents) ||
      maxActiveEvents < 0
    ) {
      throw new AppException(
        ERROR_CODES.SUBSCRIPTION_INACTIVE,
        'Subscription does not define a valid active event limit',
        HttpStatus.FORBIDDEN,
      );
    }

    return this.prisma.$transaction(
      async (tx) => {
        // Lock order #1: tenant-scoped advisory lock via $queryRaw with void::text cast
        // for reliable handling in @prisma/adapter-pg.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 1))::text AS locked`;

        // Lock order #2: parent Event row lock
        const event = await this.lockEventOrThrow(tx, tenantId, eventId);
        if (event.status !== 'DRAFT') {
          throw new AppException(
            ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
            `Cannot publish event in status "${event.status}"`,
            HttpStatus.CONFLICT,
          );
        }

        const scheduledSessions = await tx.session.findMany({
          where: { eventId, status: 'SCHEDULED' },
          select: { id: true, venueId: true },
        });
        if (scheduledSessions.length === 0) {
          throw new AppException(
            ERROR_CODES.EVENT_NO_SCHEDULED_SESSIONS,
            'Event must have at least one valid SCHEDULED session before publishing',
            HttpStatus.BAD_REQUEST,
          );
        }

        const activeCount = await tx.event.count({
          where: { tenantId, status: 'PUBLISHED' },
        });
        if (activeCount >= maxActiveEvents) {
          throw new AppException(
            ERROR_CODES.ACTIVE_EVENT_LIMIT_REACHED,
            `Tenant has reached the active event limit (${maxActiveEvents}) for its current subscription plan`,
            HttpStatus.CONFLICT,
          );
        }

        const venueSeatsMap = await this.loadVenueSeatSnapshots(
          tx,
          scheduledSessions.map((s) => s.venueId),
        );
        const inventoryPayload = scheduledSessions.map((session) => ({
          sessionId: session.id,
          seats: venueSeatsMap.get(session.venueId) ?? [],
        }));

        await this.ticketingClient.syncSessionInventory(inventoryPayload);

        const updated = await tx.event.update({
          where: { id: eventId },
          data: { status: 'PUBLISHED' },
          include: { sessions: { select: { sessionDate: true } } },
        });

        return mapEvent(updated);
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Cancels remaining SCHEDULED sessions while preserving COMPLETED and CANCELLED
   * session statuses, then derives the aggregate Event status using the single
   * shared reconciliation rule (so a PUBLISHED event with any COMPLETED session
   * becomes COMPLETED rather than CANCELLED).
   */
  async cancelEvent(tenantId: string, eventId: string): Promise<EventResponse> {
    return this.prisma.$transaction(
      async (tx) => {
        const event = await this.lockEventOrThrow(tx, tenantId, eventId);
        if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
          throw new AppException(
            ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
            `Event in terminal status "${event.status}" cannot be cancelled`,
            HttpStatus.CONFLICT,
          );
        }

        const scheduledSessions = await tx.session.findMany({
          where: { eventId, status: 'SCHEDULED' },
          select: { id: true, venueId: true },
        });

        if (event.status === 'PUBLISHED' && scheduledSessions.length > 0) {
          const venueSeatsMap = await this.loadVenueSeatSnapshots(
            tx,
            scheduledSessions.map((s) => s.venueId),
          );
          await this.ticketingClient.closeSessionSales(
            scheduledSessions.map((session) => ({
              sessionId: session.id,
              seats: venueSeatsMap.get(session.venueId) ?? [],
            })),
            'EVENT_CANCELLED',
          );
        }

        // Cancel only remaining SCHEDULED sessions; preserve COMPLETED/CANCELLED history
        await tx.session.updateMany({
          where: { eventId, status: 'SCHEDULED' },
          data: { status: 'CANCELLED' },
        });

        let nextEventStatus: EventStatus = 'CANCELLED';
        if (event.status === 'PUBLISHED') {
          const persistedSessions = await tx.session.findMany({
            where: { eventId },
            select: { status: true },
          });
          nextEventStatus = computeEventAggregateStatus(
            persistedSessions.map((s) => s.status),
          );
        }

        const updated = await tx.event.update({
          where: { id: eventId },
          data: { status: nextEventStatus },
          include: { sessions: { select: { sessionDate: true } } },
        });

        return mapEvent(updated);
      },
      { timeout: 15_000 },
    );
  }

  async completeEvent(tenantId: string, eventId: string): Promise<EventResponse> {
    return this.prisma.$transaction(async (tx) => {
      const event = await this.lockEventOrThrow(tx, tenantId, eventId);
      if (event.status !== 'PUBLISHED') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          `Only PUBLISHED events can be marked COMPLETED (current status: "${event.status}")`,
          HttpStatus.CONFLICT,
        );
      }

      const sessions = await tx.session.findMany({
        where: { eventId },
        select: { status: true },
      });
      const derivedStatus = computeEventAggregateStatus(sessions.map((s) => s.status));
      if (derivedStatus !== 'COMPLETED') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          'Event can become COMPLETED only when all sessions are terminal and at least one session is COMPLETED',
          HttpStatus.CONFLICT,
        );
      }

      const updated = await tx.event.update({
        where: { id: eventId },
        data: { status: 'COMPLETED' },
        include: { sessions: { select: { sessionDate: true } } },
      });

      return mapEvent(updated);
    });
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

  private async loadVenueSeatSnapshots(
    tx: Prisma.TransactionClient,
    venueIds: readonly string[],
  ): Promise<Map<string, TicketingSeatSnapshot[]>> {
    const uniqueVenueIds = [...new Set(venueIds)];
    const map = new Map<string, TicketingSeatSnapshot[]>();
    if (uniqueVenueIds.length === 0) {
      return map;
    }

    const seats = await tx.seat.findMany({
      where: { venueId: { in: uniqueVenueIds } },
      select: { id: true, venueId: true, rowLabel: true, seatNumber: true },
      orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }],
    });

    for (const seat of seats) {
      const list = map.get(seat.venueId) ?? [];
      list.push({
        seatId: seat.id,
        rowLabel: seat.rowLabel,
        seatNumber: seat.seatNumber,
      });
      map.set(seat.venueId, list);
    }

    return map;
  }
}

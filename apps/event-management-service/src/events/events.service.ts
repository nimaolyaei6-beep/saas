import { HttpStatus, Injectable } from '@nestjs/common';
import type { EventStatus, Prisma } from '../../generated/prisma/client.js';
import type { VerifiedTenantContext } from '../auth/jwt.types.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { isValidEventCategory } from '../common/constants/event-categories.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { formatDateOnly } from '../common/utils/time-format.util.js';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateEventDto, UpdateEventDto } from './dto/event.dto.js';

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
  constructor(private readonly prisma: PrismaService) {}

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
    const existing = await this.prisma.event.findFirst({
      where: { id: eventId, tenantId },
    });
    if (!existing) {
      throw new AppException(
        ERROR_CODES.EVENT_NOT_FOUND,
        'Event not found',
        HttpStatus.NOT_FOUND,
      );
    }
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

    const updated = await this.prisma.event.update({
      where: { id: eventId },
      data,
      include: { sessions: { select: { sessionDate: true } } },
    });
    return mapEvent(updated);
  }

  async deleteEvent(tenantId: string, eventId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.event.findFirst({
        where: { id: eventId, tenantId },
        include: { _count: { select: { sessions: true } } },
      });
      if (!existing) {
        throw new AppException(
          ERROR_CODES.EVENT_NOT_FOUND,
          'Event not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (existing.status !== 'DRAFT') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          'Only DRAFT events can be deleted; published, cancelled, and completed event history must be preserved',
          HttpStatus.CONFLICT,
        );
      }
      if (existing._count.sessions > 0) {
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
   * Publishes a DRAFT event under a tenant-scoped PostgreSQL transaction advisory lock
   * so concurrent publish requests cannot exceed the Identity subscription's maxActiveEvents.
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

    return this.prisma.$transaction(async (tx) => {
      // Serialize concurrent publish operations for the same tenant
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 1))`;

      const event = await tx.event.findFirst({
        where: { id: eventId, tenantId },
        include: { sessions: { select: { id: true, status: true, sessionDate: true } } },
      });
      if (!event) {
        throw new AppException(
          ERROR_CODES.EVENT_NOT_FOUND,
          'Event not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (event.status !== 'DRAFT') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          `Cannot publish event in status "${event.status}"`,
          HttpStatus.CONFLICT,
        );
      }

      const scheduledSessions = event.sessions.filter((s) => s.status === 'SCHEDULED');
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

      const updated = await tx.event.update({
        where: { id: eventId },
        data: { status: 'PUBLISHED' },
        include: { sessions: { select: { sessionDate: true } } },
      });

      return mapEvent(updated);
    });
  }

  async cancelEvent(tenantId: string, eventId: string): Promise<EventResponse> {
    return this.prisma.$transaction(async (tx) => {
      const event = await tx.event.findFirst({
        where: { id: eventId, tenantId },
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
          `Event in terminal status "${event.status}" cannot be cancelled`,
          HttpStatus.CONFLICT,
        );
      }

      // Cancel all remaining local SCHEDULED sessions in the same transaction
      await tx.session.updateMany({
        where: { eventId, status: 'SCHEDULED' },
        data: { status: 'CANCELLED' },
      });

      const updated = await tx.event.update({
        where: { id: eventId },
        data: { status: 'CANCELLED' },
        include: { sessions: { select: { sessionDate: true } } },
      });

      return mapEvent(updated);
    });
  }

  async completeEvent(tenantId: string, eventId: string): Promise<EventResponse> {
    return this.prisma.$transaction(async (tx) => {
      const event = await tx.event.findFirst({
        where: { id: eventId, tenantId },
        include: { sessions: { select: { status: true } } },
      });
      if (!event) {
        throw new AppException(
          ERROR_CODES.EVENT_NOT_FOUND,
          'Event not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (event.status !== 'PUBLISHED') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          `Only PUBLISHED events can be marked COMPLETED (current status: "${event.status}")`,
          HttpStatus.CONFLICT,
        );
      }

      const hasScheduled = event.sessions.some((s) => s.status === 'SCHEDULED');
      const hasCompleted = event.sessions.some((s) => s.status === 'COMPLETED');
      if (hasScheduled || !hasCompleted) {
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
}

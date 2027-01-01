import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { EventStatus, Prisma } from '../../generated/prisma/client.js';
import type { VerifiedTenantContext } from '../auth/jwt.types.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { isValidEventCategory } from '../common/constants/event-categories.js';
import {
  LIFECYCLE_LEASE_RENEW_INTERVAL_MS,
  LIFECYCLE_LEASE_SECONDS,
  MAX_SEATS_PER_SESSION,
  computeLifecycleBackoffMs,
  type EventPendingOperation,
} from '../common/constants/inventory-limits.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import { computeEventAggregateStatus } from '../common/utils/event-lifecycle.util.js';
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
import type { CreateEventDto, UpdateEventDto } from './dto/event.dto.js';
import type { PublicEventQueryDto } from './dto/public-event-query.dto.js';
import { PosterStorageService } from './poster-storage.service.js';

export interface EventResponse {
  id: string;
  tenantId: string;
  title: string;
  description: string | null;
  category: string;
  status: EventStatus;
  posterKey: string | null;
  posterUrl: string | null;
  salesStartAt: Date | null;
  pendingOperation: string | null;
  pendingOperationLastError: string | null;
  startsAtDate: string | null;
  endsAtDate: string | null;
  cities: string[];
  sessionCount: number;
  createdAt: Date;
  updatedAt: Date;
}

interface LockedEventRow {
  id: string;
  tenantId: string;
  status: EventStatus;
  pendingOperation: string | null;
  pendingOperationAttempts: number;
  pendingOperationClaimToken: string | null;
  pendingOperationLeaseExpiresAt: Date | null;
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

function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSensitiveText(raw).slice(0, 1000);
}

function clearEventPendingData(): Prisma.EventUpdateInput {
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

function parseOptionalSalesStartAt(raw: string | null | undefined): Date | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppException(
      ERROR_CODES.VALIDATION_ERROR,
      'salesStartAt must be a valid ISO 8601 date-time string',
      HttpStatus.BAD_REQUEST,
    );
  }
  return parsed;
}

function mapEvent(event: {
  id: string;
  tenantId: string;
  title: string;
  description: string | null;
  category: string;
  status: EventStatus;
  posterKey?: string | null;
  salesStartAt?: Date | null;
  pendingOperation?: string | null;
  pendingOperationLastError?: string | null;
  createdAt: Date;
  updatedAt: Date;
  sessions?: Array<{ sessionDate: Date; venue?: { city: string } | null }>;
}): EventResponse {
  const dates = (event.sessions ?? [])
    .map((s) => formatDateOnly(s.sessionDate))
    .sort();
  const cities = [
    ...new Set(
      (event.sessions ?? [])
        .map((s) => s.venue?.city?.trim() ?? '')
        .filter((city) => city.length > 0),
    ),
  ].sort((a, b) => a.localeCompare(b));
  const posterKey = event.posterKey ?? null;

  return {
    id: event.id,
    tenantId: event.tenantId,
    title: event.title,
    description: event.description,
    category: event.category,
    status: event.status,
    posterKey,
    posterUrl: posterKey
      ? `/api/v1/event-management/public/events/posters/${posterKey}`
      : null,
    salesStartAt: event.salesStartAt ?? null,
    pendingOperation: event.pendingOperation ?? null,
    pendingOperationLastError: event.pendingOperationLastError ?? null,
    startsAtDate: dates.length > 0 ? dates[0] : null,
    endsAtDate: dates.length > 0 ? dates[dates.length - 1] : null,
    cities,
    sessionCount: event.sessions?.length ?? 0,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ticketingClient: TicketingClientService,
    private readonly posterStorage: PosterStorageService,
  ) {}

  async listPublishedEvents(query: PublicEventQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const searchTerm = query.search?.trim();
    const cityTerm = query.city?.trim();

    const strictDateRegex = /^\d{4}-\d{2}-\d{2}$/;
    let fromDate: Date | undefined;
    let toDate: Date | undefined;
    if (query.fromDate !== undefined) {
      if (typeof query.fromDate !== 'string' || !strictDateRegex.test(query.fromDate)) {
        throw new AppException(
          ERROR_CODES.VALIDATION_ERROR,
          'fromDate must be in YYYY-MM-DD format',
          HttpStatus.BAD_REQUEST,
        );
      }
      fromDate = dateStringToPrismaDate(query.fromDate);
    }
    if (query.toDate !== undefined) {
      if (typeof query.toDate !== 'string' || !strictDateRegex.test(query.toDate)) {
        throw new AppException(
          ERROR_CODES.VALIDATION_ERROR,
          'toDate must be in YYYY-MM-DD format',
          HttpStatus.BAD_REQUEST,
        );
      }
      toDate = dateStringToPrismaDate(query.toDate);
    }
    if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'fromDate cannot be after toDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const hasSessionFilter = Boolean(cityTerm || fromDate || toDate);
    const sessionWhere: Prisma.SessionWhereInput = {
      status: 'SCHEDULED',
      pendingOperation: null,
      ...(cityTerm
        ? {
            venue: { city: { equals: cityTerm, mode: 'insensitive' } },
          }
        : {}),
      ...(fromDate || toDate
        ? {
            sessionDate: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            },
          }
        : {}),
    };

    const where: Prisma.EventWhereInput = {
      status: 'PUBLISHED',
      pendingOperation: null,
      ...(query.category ? { category: query.category } : {}),
      ...(searchTerm
        ? {
            title: { contains: searchTerm, mode: 'insensitive' },
          }
        : {}),
      ...(hasSessionFilter
        ? {
            sessions: {
              some: sessionWhere,
            },
          }
        : {}),
    };

    const [events, total] = await this.prisma.$transaction([
      this.prisma.event.findMany({
        where,
        include: {
          sessions: {
            where: { status: 'SCHEDULED', pendingOperation: null },
            select: {
              sessionDate: true,
              venue: { select: { city: true } },
            },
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

  async listPublishedEventCities(): Promise<string[]> {
    const venues = await this.prisma.venue.findMany({
      where: {
        sessions: {
          some: {
            status: 'SCHEDULED',
            pendingOperation: null,
            event: {
              status: 'PUBLISHED',
              pendingOperation: null,
            },
          },
        },
      },
      select: { city: true },
      distinct: ['city'],
      orderBy: { city: 'asc' },
    });

    return [
      ...new Set(
        venues
          .map((venue) => venue.city.trim())
          .filter((city) => city.length > 0),
      ),
    ].sort((a, b) => a.localeCompare(b));
  }

  async getPublishedEvent(eventId: string): Promise<EventResponse> {
    const event = await this.prisma.event.findFirst({
      where: { id: eventId, status: 'PUBLISHED', pendingOperation: null },
      include: {
        sessions: {
          where: { status: 'SCHEDULED', pendingOperation: null },
          select: {
            sessionDate: true,
            venue: { select: { city: true } },
          },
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
      where: { id: eventId, status: 'PUBLISHED', pendingOperation: null },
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
      where: { eventId, status: 'SCHEDULED', pendingOperation: null },
      include: {
        venue: { select: { id: true, name: true, city: true } },
        timeSlot: { select: { id: true, startsAt: true, endsAt: true } },
      },
      orderBy: [{ sessionDate: 'asc' }, { timeSlot: { startsAt: 'asc' } }],
    });

    return sessions.map((session) => ({
      id: session.id,
      eventId: session.eventId,
      venueId: session.venueId,
      venueName: session.venue.name,
      venueCity: session.venue.city,
      timeSlotId: session.timeSlotId,
      slotDate: formatDateOnly(session.sessionDate),
      startTime: formatTimeToHHMM(session.timeSlot.startsAt),
      endTime: formatTimeToHHMM(session.timeSlot.endsAt),
      ticketPrice: session.ticketPrice.toString(),
      status: session.status,
    }));
  }

  async getPublicPoster(posterKey: string): Promise<{ buffer: Buffer; contentType: string }> {
    return this.posterStorage.readPoster(posterKey);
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
    const salesStartAt = parseOptionalSalesStartAt(dto.salesStartAt);

    const created = await this.prisma.event.create({
      data: {
        tenantId,
        title,
        description: dto.description?.trim() ?? null,
        category,
        status: 'DRAFT',
        ...(salesStartAt !== undefined ? { salesStartAt } : {}),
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
      if (existing.pendingOperation !== null) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Event has a pending "${existing.pendingOperation}" operation and cannot be edited until it completes`,
          HttpStatus.CONFLICT,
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
      if (dto.salesStartAt !== undefined) {
        data.salesStartAt = parseOptionalSalesStartAt(dto.salesStartAt);
      }

      const updated = await tx.event.update({
        where: { id: eventId },
        data,
        include: { sessions: { select: { sessionDate: true } } },
      });
      return mapEvent(updated);
    });
  }

  async uploadEventPoster(
    tenantId: string,
    eventId: string,
    fileBuffer: Buffer,
  ): Promise<EventResponse> {
    // Check editability before writing anything to disk
    const current = await this.prisma.event.findFirst({
      where: { id: eventId, tenantId },
      select: { id: true, status: true, pendingOperation: true },
    });
    if (!current) {
      throw new AppException(
        ERROR_CODES.EVENT_NOT_FOUND,
        'Event not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (current.pendingOperation !== null) {
      throw new AppException(
        ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
        `Event has a pending "${current.pendingOperation}" operation and cannot be edited until it completes`,
        HttpStatus.CONFLICT,
      );
    }
    if (current.status !== 'DRAFT') {
      throw new AppException(
        ERROR_CODES.EVENT_NOT_EDITABLE,
        'Only DRAFT events can update their poster image',
        HttpStatus.CONFLICT,
      );
    }

    const saved = await this.posterStorage.savePoster(fileBuffer);
    let previousPosterKey: string | null = null;
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const existing = await this.lockEventOrThrow(tx, tenantId, eventId);
        if (existing.pendingOperation !== null) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Event has a pending "${existing.pendingOperation}" operation and cannot be edited until it completes`,
            HttpStatus.CONFLICT,
          );
        }
        if (existing.status !== 'DRAFT') {
          throw new AppException(
            ERROR_CODES.EVENT_NOT_EDITABLE,
            'Only DRAFT events can update their poster image',
            HttpStatus.CONFLICT,
          );
        }
        const prev = await tx.event.findUnique({
          where: { id: eventId },
          select: { posterKey: true },
        });
        previousPosterKey = prev?.posterKey ?? null;

        const row = await tx.event.update({
          where: { id: eventId },
          data: { posterKey: saved.posterKey },
          include: { sessions: { select: { sessionDate: true } } },
        });
        return mapEvent(row);
      });

      if (previousPosterKey && previousPosterKey !== saved.posterKey) {
        await this.posterStorage.deletePoster(previousPosterKey);
      }
      return updated;
    } catch (error) {
      await this.posterStorage.deletePoster(saved.posterKey);
      throw error;
    }
  }

  async deleteEvent(tenantId: string, eventId: string): Promise<void> {
    const deletedPosterKey = await this.prisma.$transaction(async (tx) => {
      const existing = await this.lockEventOrThrow(tx, tenantId, eventId);
      if (existing.pendingOperation !== null) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Event has a pending "${existing.pendingOperation}" operation and cannot be deleted until it completes`,
          HttpStatus.CONFLICT,
        );
      }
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

      const row = await tx.event.findUnique({
        where: { id: eventId },
        select: { posterKey: true },
      });
      await tx.event.delete({ where: { id: eventId } });
      return row?.posterKey ?? null;
    });

    if (deletedPosterKey) {
      await this.posterStorage.deletePoster(deletedPosterKey);
    }
  }

  /**
   * Publishes a DRAFT event using a durable two-phase saga with ZERO HTTP calls
   * inside open Prisma transactions:
   * 1. Short Tx 1: acquire tenant advisory lock + Event row lock, verify ACTIVE
   *    subscription & dynamic quota (counting both PUBLISHED and pending PUBLISH
   *    DRAFT events), verify seat limits, persist pending_operation='PUBLISH'
   *    with a lease timestamp, snapshot session inventory payloads, commit.
   * 2. Outside Tx: call Ticketing syncSessionInventory (batched) and strictly
   *    validate EVERY session returned status='SYNCED'.
   * 3. On failure: record attempt/backoff/sanitized error durably and rethrow;
   *    event stays DRAFT (never sellable).
   * 4. Short Tx 2: verify event is still DRAFT + pending_operation='PUBLISH',
   *    transition to PUBLISHED, and clear pending metadata.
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

    const prepared = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 1))::text AS locked`;

      const event = await this.lockEventOrThrow(tx, tenantId, eventId);
      if (event.pendingOperation === 'CANCEL') {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Event cancellation is currently pending; event cannot be published',
          HttpStatus.CONFLICT,
        );
      }
      if (
        event.pendingOperation === 'PUBLISH' &&
        isLeaseActive(event.pendingOperationLeaseExpiresAt)
      ) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Event publish is already in progress',
          HttpStatus.CONFLICT,
        );
      }
      if (event.status !== 'DRAFT') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          `Cannot publish event in status "${event.status}"`,
          HttpStatus.CONFLICT,
        );
      }

      const scheduledSessions = await tx.session.findMany({
        where: { eventId, status: 'SCHEDULED' },
        select: { id: true, venueId: true, revision: true },
        orderBy: { id: 'asc' },
      });
      if (scheduledSessions.length === 0) {
        throw new AppException(
          ERROR_CODES.EVENT_NO_SCHEDULED_SESSIONS,
          'Event must have at least one valid SCHEDULED session before publishing',
          HttpStatus.BAD_REQUEST,
        );
      }

      // Count both already PUBLISHED events and other DRAFT events with an in-flight
      // PUBLISH saga so concurrent publishes cannot exceed maxActiveEvents.
      const reservedActiveCount = await tx.event.count({
        where: {
          tenantId,
          id: { not: eventId },
          OR: [
            { status: 'PUBLISHED' },
            { status: 'DRAFT', pendingOperation: 'PUBLISH' },
          ],
        },
      });
      if (reservedActiveCount >= maxActiveEvents) {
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
      const inventoryPayload = scheduledSessions.map((session) => {
        const seats = venueSeatsMap.get(session.venueId) ?? [];
        if (seats.length === 0) {
          throw new AppException(
            ERROR_CODES.VENUE_NO_SEATS,
            `Venue ${session.venueId} has no physical seats and cannot be published`,
            HttpStatus.BAD_REQUEST,
          );
        }
        if (seats.length > MAX_SEATS_PER_SESSION) {
          throw new AppException(
            ERROR_CODES.INVALID_SEAT_LAYOUT,
            `Session ${session.id} exceeds the maximum supported limit of ${MAX_SEATS_PER_SESSION} seats`,
            HttpStatus.BAD_REQUEST,
          );
        }
        return {
          sessionId: session.id,
          sessionRevision: session.revision ?? 1,
          seats,
        };
      });

      const now = new Date();
      const leaseUntil = new Date(now.getTime() + LIFECYCLE_LEASE_SECONDS * 1000);
      const claimToken = randomUUID();
      await tx.event.update({
        where: { id: eventId },
        data: {
          pendingOperation: 'PUBLISH',
          ...(event.pendingOperation !== 'PUBLISH' ? { pendingOperationAt: now } : {}),
          pendingOperationNextRetryAt: leaseUntil,
          pendingOperationClaimToken: claimToken,
          pendingOperationLeaseExpiresAt: leaseUntil,
        },
      });

      return {
        claimToken,
        inventoryPayload,
        expectedSessionIds: scheduledSessions.map((s) => s.id),
      };
    });

    return this.executeAndFinalizePublish(
      tenantId,
      eventId,
      prepared.claimToken,
      prepared.inventoryPayload,
      prepared.expectedSessionIds,
    );
  }

  /**
   * Cancels remaining SCHEDULED sessions of a DRAFT or PUBLISHED event using a
   * durable two-phase saga with ZERO HTTP calls inside open Prisma transactions.
   *
   * - If the event is DRAFT with no prior pending PUBLISH (and no sessions with
   *   pending INIT_INVENTORY), no Ticketing inventory exists, so it finalizes
   *   CANCELLED immediately in a single local transaction.
   * - Otherwise, pending_operation='CANCEL' is persisted FIRST (causing Ticketing
   *   to fail closed immediately via ticketing-context), all affected sessions
   *   are closed in Ticketing outside any transaction, and only after EVERY batch
   *   succeeds is the Event finalized (CANCELLED or COMPLETED per aggregate rule).
   */
  async cancelEvent(tenantId: string, eventId: string): Promise<EventResponse> {
    const prepared = await this.prisma.$transaction(async (tx) => {
      const event = await this.lockEventOrThrow(tx, tenantId, eventId);
      if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          `Event in terminal status "${event.status}" cannot be cancelled`,
          HttpStatus.CONFLICT,
        );
      }
      if (
        event.pendingOperation === 'CANCEL' &&
        isLeaseActive(event.pendingOperationLeaseExpiresAt)
      ) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Event cancellation is already in progress',
          HttpStatus.CONFLICT,
        );
      }

      const scheduledSessions = await tx.session.findMany({
        where: { eventId, status: 'SCHEDULED' },
        select: { id: true, venueId: true, pendingOperation: true },
        orderBy: { id: 'asc' },
      });

      if (scheduledSessions.some((s) => s.pendingOperation === 'UPDATE')) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'One or more sessions have a pending "UPDATE" operation; cannot cancel event until it completes',
          HttpStatus.CONFLICT,
        );
      }

      const needsTicketingClose =
        scheduledSessions.length > 0 &&
        (event.status === 'PUBLISHED' ||
          event.pendingOperation === 'PUBLISH' ||
          event.pendingOperation === 'CANCEL' ||
          scheduledSessions.some((s) => s.pendingOperation !== null));

      if (!needsTicketingClose) {
        await tx.session.updateMany({
          where: { eventId, status: 'SCHEDULED' },
          data: {
            status: 'CANCELLED',
            pendingOperation: null,
            pendingOperationAt: null,
            pendingOperationAttempts: 0,
            pendingOperationNextRetryAt: null,
            pendingOperationLastError: null,
            pendingOperationClaimToken: null,
            pendingOperationLeaseExpiresAt: null,
          },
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
          data: {
            status: nextEventStatus,
            ...clearEventPendingData(),
          },
          include: { sessions: { select: { sessionDate: true } } },
        });
        return { kind: 'DONE' as const, event: mapEvent(updated) };
      }

      const venueSeatsMap = await this.loadVenueSeatSnapshots(
        tx,
        scheduledSessions.map((s) => s.venueId),
      );
      const closePayload = scheduledSessions.map((session) => ({
        sessionId: session.id,
        seats: venueSeatsMap.get(session.venueId) ?? [],
      }));

      const now = new Date();
      const leaseUntil = new Date(now.getTime() + LIFECYCLE_LEASE_SECONDS * 1000);
      const claimToken = randomUUID();
      const preemptingOtherOp = event.pendingOperation !== 'CANCEL';
      await tx.event.update({
        where: { id: eventId },
        data: {
          pendingOperation: 'CANCEL',
          ...(preemptingOtherOp
            ? {
                pendingOperationAt: now,
                pendingOperationAttempts: 0,
                pendingOperationLastError: null,
              }
            : {}),
          pendingOperationNextRetryAt: leaseUntil,
          pendingOperationClaimToken: claimToken,
          pendingOperationLeaseExpiresAt: leaseUntil,
        },
      });

      return { kind: 'PENDING_CLOSE' as const, claimToken, closePayload };
    });

    if (prepared.kind === 'DONE') {
      return prepared.event;
    }

    return this.executeAndFinalizeCancel(
      tenantId,
      eventId,
      prepared.claimToken,
      prepared.closePayload,
    );
  }

  /**
   * Idempotently marks a PUBLISHED event COMPLETED when all sessions are terminal
   * and at least one session is COMPLETED. Calling this on an event that has
   * already legitimately reached COMPLETED returns 200 OK instead of failing.
   */
  async completeEvent(tenantId: string, eventId: string): Promise<EventResponse> {
    return this.prisma.$transaction(async (tx) => {
      const event = await this.lockEventOrThrow(tx, tenantId, eventId);
      if (event.pendingOperation !== null) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          `Event has a pending "${event.pendingOperation}" operation and cannot be completed yet`,
          HttpStatus.CONFLICT,
        );
      }

      const sessions = await tx.session.findMany({
        where: { eventId },
        select: { status: true },
      });
      const derivedStatus = computeEventAggregateStatus(sessions.map((s) => s.status));

      if (event.status === 'COMPLETED') {
        if (derivedStatus !== 'COMPLETED') {
          throw new AppException(
            ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
            'Event is marked COMPLETED but its session aggregate state is inconsistent',
            HttpStatus.CONFLICT,
          );
        }
        const current = await tx.event.findUniqueOrThrow({
          where: { id: eventId },
          include: { sessions: { select: { sessionDate: true } } },
        });
        return mapEvent(current);
      }

      if (event.status !== 'PUBLISHED') {
        throw new AppException(
          ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
          `Only PUBLISHED events can be marked COMPLETED (current status: "${event.status}")`,
          HttpStatus.CONFLICT,
        );
      }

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

  /**
   * Reconciles a single event with a persisted pending_operation ('PUBLISH' or 'CANCEL').
   * Safe to invoke repeatedly across restarts and concurrent workers.
   */
  async reconcilePendingEvent(eventId: string): Promise<boolean> {
    const claim = await this.prisma.$transaction(async (tx) => {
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
        WHERE id = ${eventId}::uuid
          AND pending_operation IS NOT NULL
          AND (pending_operation_next_retry_at IS NULL OR pending_operation_next_retry_at <= NOW())
          AND (pending_operation_lease_expires_at IS NULL OR pending_operation_lease_expires_at <= NOW())
        FOR UPDATE SKIP LOCKED
      `;

      const row = locked[0];
      if (!row || !row.pending_operation) {
        return null;
      }

      const op = row.pending_operation as EventPendingOperation;
      const scheduledSessions = await tx.session.findMany({
        where: { eventId: row.id, status: 'SCHEDULED' },
        select: { id: true, venueId: true, revision: true },
        orderBy: { id: 'asc' },
      });
      const venueSeatsMap = await this.loadVenueSeatSnapshots(
        tx,
        scheduledSessions.map((s) => s.venueId),
      );

      const leaseUntil = new Date(Date.now() + LIFECYCLE_LEASE_SECONDS * 1000);
      const claimToken = randomUUID();
      await tx.event.update({
        where: { id: row.id },
        data: {
          pendingOperationNextRetryAt: leaseUntil,
          pendingOperationClaimToken: claimToken,
          pendingOperationLeaseExpiresAt: leaseUntil,
        },
      });

      return {
        eventId: row.id,
        tenantId: row.tenant_id,
        operation: op,
        claimToken,
        scheduledSessions,
        venueSeatsMap,
      };
    });

    if (!claim) {
      return false;
    }

    if (claim.operation === 'PUBLISH') {
      const inventoryPayload = claim.scheduledSessions.map((session) => ({
        sessionId: session.id,
        sessionRevision: session.revision ?? 1,
        seats: claim.venueSeatsMap.get(session.venueId) ?? [],
      }));
      await this.executeAndFinalizePublish(
        claim.tenantId,
        claim.eventId,
        claim.claimToken,
        inventoryPayload,
        claim.scheduledSessions.map((s) => s.id),
      );
      return true;
    }

    const closePayload = claim.scheduledSessions.map((session) => ({
      sessionId: session.id,
      seats: claim.venueSeatsMap.get(session.venueId) ?? [],
    }));
    await this.executeAndFinalizeCancel(
      claim.tenantId,
      claim.eventId,
      claim.claimToken,
      closePayload,
    );
    return true;
  }

  async renewEventClaimLease(
    eventId: string,
    claimToken: string,
    expectedOp: EventPendingOperation,
    leaseSeconds = LIFECYCLE_LEASE_SECONDS,
  ): Promise<boolean> {
    const renewed = await this.prisma.$executeRaw`
      UPDATE events
      SET pending_operation_lease_expires_at = NOW() + (${leaseSeconds} * INTERVAL '1 second'),
          pending_operation_next_retry_at = NOW() + (${leaseSeconds} * INTERVAL '1 second')
      WHERE id = ${eventId}::uuid
        AND pending_operation = ${expectedOp}
        AND pending_operation_claim_token = ${claimToken}::uuid
    `;
    return Number(renewed) === 1;
  }

  private startEventLeaseHeartbeat(
    eventId: string,
    claimToken: string,
    expectedOp: EventPendingOperation,
    intervalMs = LIFECYCLE_LEASE_RENEW_INTERVAL_MS,
  ): { stop: () => Promise<void>; isOwnershipLost: () => boolean } {
    let stopped = false;
    let ownershipLost = false;
    let inFlight: Promise<void> | null = null;
    const timer = setInterval(() => {
      if (stopped || ownershipLost || inFlight) {
        return;
      }
      inFlight = this.renewEventClaimLease(eventId, claimToken, expectedOp)
        .then((renewed) => {
          if (!renewed) {
            ownershipLost = true;
            stopped = true;
            clearInterval(timer);
            this.logger.warn(
              `Event ${eventId} (${expectedOp}) lease renewal returned false; claim ownership lost.`,
            );
          }
        })
        .catch((error: unknown) => {
          ownershipLost = true;
          stopped = true;
          clearInterval(timer);
          this.logger.warn(
            `Event ${eventId} (${expectedOp}) lease renewal failed; treating claim ownership as uncertain: ${sanitizeErrorMessage(error)}`,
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

  private async executeAndFinalizePublish(
    tenantId: string,
    eventId: string,
    claimToken: string,
    inventoryPayload: Array<{
      sessionId: string;
      sessionRevision?: number;
      seats: TicketingSeatSnapshot[];
    }>,
    expectedSessionIds: string[],
  ): Promise<EventResponse> {
    if (expectedSessionIds.length === 0) {
      await this.recordEventPendingFailure(
        eventId,
        'PUBLISH',
        claimToken,
        new Error('Event has no SCHEDULED sessions to publish'),
      );
      throw new AppException(
        ERROR_CODES.EVENT_NO_SCHEDULED_SESSIONS,
        'Event must have at least one valid SCHEDULED session before publishing',
        HttpStatus.BAD_REQUEST,
      );
    }

    const heartbeat = this.startEventLeaseHeartbeat(eventId, claimToken, 'PUBLISH');
    try {
      const syncResult = await this.ticketingClient.syncSessionInventory(
        inventoryPayload,
        { shouldContinue: () => !heartbeat.isOwnershipLost() },
      );
      if (heartbeat.isOwnershipLost()) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Event publish lease ownership was lost while synchronizing inventory',
          HttpStatus.CONFLICT,
        );
      }
      this.ticketingClient.assertAllSessionsSynced(expectedSessionIds, syncResult);
    } catch (error) {
      await heartbeat.stop();
      if (
        !heartbeat.isOwnershipLost() &&
        !(error instanceof AppException && error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING)
      ) {
        await this.recordEventPendingFailure(eventId, 'PUBLISH', claimToken, error);
      }
      throw error;
    } finally {
      await heartbeat.stop();
    }

    if (heartbeat.isOwnershipLost()) {
      throw new AppException(
        ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
        'Event publish could not be finalized because lease ownership was lost',
        HttpStatus.CONFLICT,
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 1))::text AS locked`;
        const event = await this.lockEventOrThrow(tx, tenantId, eventId);

        if (
          event.pendingOperation !== 'PUBLISH' ||
          event.status !== 'DRAFT' ||
          event.pendingOperationClaimToken !== claimToken
        ) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Event publish could not be finalized because state or ownership changed concurrently (status="${event.status}", pendingOperation="${event.pendingOperation ?? 'none'}")`,
            HttpStatus.CONFLICT,
          );
        }

        const updated = await tx.event.update({
          where: { id: eventId },
          data: {
            status: 'PUBLISHED',
            ...clearEventPendingData(),
          },
          include: { sessions: { select: { sessionDate: true } } },
        });

        return mapEvent(updated);
      });
    } catch (error) {
      if (!(error instanceof AppException && error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING)) {
        await this.recordEventPendingFailure(eventId, 'PUBLISH', claimToken, error);
      }
      throw error;
    }
  }

  private async executeAndFinalizeCancel(
    tenantId: string,
    eventId: string,
    claimToken: string,
    closePayload: Array<{ sessionId: string; seats: TicketingSeatSnapshot[] }>,
  ): Promise<EventResponse> {
    if (closePayload.length > 0) {
      const heartbeat = this.startEventLeaseHeartbeat(eventId, claimToken, 'CANCEL');
      try {
        const inventoryCheck = await this.ticketingClient.inspectSessionsInventoryBatch(
          closePayload.map((item) => item.sessionId),
        );
        if (heartbeat.isOwnershipLost()) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            'Event cancellation lease ownership was lost while inspecting ticket activity',
            HttpStatus.CONFLICT,
          );
        }
        const blocked = inventoryCheck.sessions.filter(
          (s) => s.soldSeats > 0 || s.activeReservedSeats > 0,
        );
        if (blocked.length > 0) {
          await heartbeat.stop();
          await this.clearEventPendingClaim(eventId, 'CANCEL', claimToken);
          throw new AppException(
            ERROR_CODES.SESSION_HAS_TICKET_ACTIVITY,
            'Cannot cancel event because one or more sessions have sold tickets or active reservations',
            HttpStatus.CONFLICT,
            { sessions: blocked },
          );
        }

        await this.ticketingClient.closeSessionSales(closePayload, 'EVENT_CANCELLED', {
          shouldContinue: () => !heartbeat.isOwnershipLost(),
        });
        if (heartbeat.isOwnershipLost()) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            'Event cancellation lease ownership was lost while closing sales',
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
          await this.recordEventPendingFailure(eventId, 'CANCEL', claimToken, error);
        }
        throw error;
      } finally {
        await heartbeat.stop();
      }

      if (heartbeat.isOwnershipLost()) {
        throw new AppException(
          ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
          'Event cancellation could not be finalized because lease ownership was lost',
          HttpStatus.CONFLICT,
        );
      }
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const event = await this.lockEventOrThrow(tx, tenantId, eventId);
        if (
          event.pendingOperation !== 'CANCEL' ||
          event.pendingOperationClaimToken !== claimToken
        ) {
          throw new AppException(
            ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
            `Event cancellation could not be finalized because state or ownership changed concurrently (status="${event.status}", pendingOperation="${event.pendingOperation ?? 'none'}")`,
            HttpStatus.CONFLICT,
          );
        }

        await tx.session.updateMany({
          where: { eventId, status: 'SCHEDULED' },
          data: {
            status: 'CANCELLED',
            pendingOperation: null,
            pendingOperationAt: null,
            pendingOperationAttempts: 0,
            pendingOperationNextRetryAt: null,
            pendingOperationLastError: null,
            pendingOperationClaimToken: null,
            pendingOperationLeaseExpiresAt: null,
          },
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
          data: {
            status: nextEventStatus,
            ...clearEventPendingData(),
          },
          include: { sessions: { select: { sessionDate: true } } },
        });

        return mapEvent(updated);
      });
    } catch (error) {
      if (!(error instanceof AppException && error.code === ERROR_CODES.LIFECYCLE_OPERATION_PENDING)) {
        await this.recordEventPendingFailure(eventId, 'CANCEL', claimToken, error);
      }
      throw error;
    }
  }

  private async recordEventPendingFailure(
    eventId: string,
    expectedOp: EventPendingOperation,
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
          FROM events
          WHERE id = ${eventId}::uuid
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
        await tx.event.update({
          where: { id: eventId },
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
      // Best-effort durable error recording; original error will still surface.
    }
  }

  private async clearEventPendingClaim(
    eventId: string,
    expectedOp: EventPendingOperation,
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
          FROM events
          WHERE id = ${eventId}::uuid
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
        await tx.event.update({
          where: { id: eventId },
          data: clearEventPendingData(),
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
        pending_operation_attempts: number;
        pending_operation_claim_token: string | null;
        pending_operation_lease_expires_at: Date | null;
      }>
    >`
      SELECT
        id,
        tenant_id,
        status,
        pending_operation,
        pending_operation_attempts,
        pending_operation_claim_token,
        pending_operation_lease_expires_at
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
      pendingOperationAttempts: row.pending_operation_attempts ?? 0,
      pendingOperationClaimToken: row.pending_operation_claim_token ?? null,
      pendingOperationLeaseExpiresAt: row.pending_operation_lease_expires_at ?? null,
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

import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  EVENT_CATEGORIES,
  type EventCategory,
} from '../common/constants/event-categories.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { fetchJsonWithTimeout } from '../common/utils/http-client.util.js';
import { MAX_PG_BIGINT } from '../common/utils/money.util.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { INTERNAL_SERVICE_KEY_HEADER } from '../identity-client/identity-client.service.js';

export const UPSTREAM_EVENT_STATUSES = [
  'DRAFT',
  'PUBLISHED',
  'CANCELLED',
  'COMPLETED',
] as const;
export type UpstreamEventStatus = (typeof UPSTREAM_EVENT_STATUSES)[number];

export const UPSTREAM_SESSION_STATUSES = [
  'SCHEDULED',
  'CANCELLED',
  'COMPLETED',
] as const;
export type UpstreamSessionStatus = (typeof UPSTREAM_SESSION_STATUSES)[number];

export const UPSTREAM_EVENT_PENDING_OPERATIONS = ['PUBLISH', 'CANCEL'] as const;
export type UpstreamEventPendingOperation =
  (typeof UPSTREAM_EVENT_PENDING_OPERATIONS)[number];

export const UPSTREAM_SESSION_PENDING_OPERATIONS = [
  'INIT_INVENTORY',
  'UPDATE',
  'CANCEL',
  'COMPLETE',
] as const;
export type UpstreamSessionPendingOperation =
  (typeof UPSTREAM_SESSION_PENDING_OPERATIONS)[number];

export interface SessionTicketingContext {
  sessionId: string;
  eventId: string;
  tenantId: string;
  eventTitle: string;
  eventCategory: EventCategory;
  ticketPrice: string;
  sessionRevision: number;
  eventStatus: UpstreamEventStatus;
  sessionStatus: UpstreamSessionStatus;
  eventPendingOperation: UpstreamEventPendingOperation | null;
  sessionPendingOperation: UpstreamSessionPendingOperation | null;
  salesEligible: boolean;
  salesStartAt?: string | null;
  venueId: string;
  venueName: string;
  venueCity?: string | null;
  timeSlotId: string;
  slotDate: string;
  startTime: string;
  endTime: string;
}

export interface SessionBatchMetadataItem {
  sessionId: string;
  eventId: string;
  tenantId: string;
  eventTitle: string;
  eventCategory: string;
  eventStatus: string;
  sessionStatus: string;
  salesStartAt: string | null;
  venueId: string;
  venueName: string;
  venueCity: string | null;
  timeSlotId: string;
  slotDate: string;
  startTime: string;
  endTime: string;
}

export interface TenantEventSummaryItem {
  id: string;
  title: string;
  category: string;
  status: string;
}

const NON_NEGATIVE_INT_REGEX = /^\d+$/;

function isValidNonNegativeBigIntString(value: unknown): value is string {
  if (typeof value !== 'string' || !NON_NEGATIVE_INT_REGEX.test(value)) {
    return false;
  }
  const parsed = BigInt(value);
  return parsed >= 0n && parsed <= MAX_PG_BIGINT;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateTicketingContextPayload(
  rawData: unknown,
  expectedSessionId: string,
): SessionTicketingContext | null {
  if (typeof rawData !== 'object' || rawData === null) {
    return null;
  }
  const d = rawData as Record<string, unknown>;

  if (
    typeof d.sessionId !== 'string' ||
    !isUUID(d.sessionId) ||
    d.sessionId !== expectedSessionId
  ) {
    return null;
  }
  if (typeof d.eventId !== 'string' || !isUUID(d.eventId)) {
    return null;
  }
  if (typeof d.tenantId !== 'string' || !isUUID(d.tenantId)) {
    return null;
  }
  if (!isNonEmptyString(d.eventTitle)) {
    return null;
  }
  if (
    typeof d.eventCategory !== 'string' ||
    !(EVENT_CATEGORIES as readonly string[]).includes(d.eventCategory)
  ) {
    return null;
  }
  if (!isValidNonNegativeBigIntString(d.ticketPrice)) {
    return null;
  }
  if (
    typeof d.sessionRevision !== 'number' ||
    !Number.isSafeInteger(d.sessionRevision) ||
    d.sessionRevision < 1
  ) {
    return null;
  }
  if (
    typeof d.eventStatus !== 'string' ||
    !(UPSTREAM_EVENT_STATUSES as readonly string[]).includes(d.eventStatus)
  ) {
    return null;
  }
  if (
    typeof d.sessionStatus !== 'string' ||
    !(UPSTREAM_SESSION_STATUSES as readonly string[]).includes(d.sessionStatus)
  ) {
    return null;
  }

  let eventPendingOperation: UpstreamEventPendingOperation | null = null;
  if (d.eventPendingOperation !== undefined && d.eventPendingOperation !== null) {
    if (
      typeof d.eventPendingOperation !== 'string' ||
      !(UPSTREAM_EVENT_PENDING_OPERATIONS as readonly string[]).includes(
        d.eventPendingOperation,
      )
    ) {
      return null;
    }
    eventPendingOperation = d.eventPendingOperation as UpstreamEventPendingOperation;
  }

  let sessionPendingOperation: UpstreamSessionPendingOperation | null = null;
  if (d.sessionPendingOperation !== undefined && d.sessionPendingOperation !== null) {
    if (
      typeof d.sessionPendingOperation !== 'string' ||
      !(UPSTREAM_SESSION_PENDING_OPERATIONS as readonly string[]).includes(
        d.sessionPendingOperation,
      )
    ) {
      return null;
    }
    sessionPendingOperation =
      d.sessionPendingOperation as UpstreamSessionPendingOperation;
  }

  if (d.salesEligible !== undefined && typeof d.salesEligible !== 'boolean') {
    return null;
  }
  const computedEligible =
    d.eventStatus === 'PUBLISHED' &&
    d.sessionStatus === 'SCHEDULED' &&
    eventPendingOperation === null &&
    sessionPendingOperation === null;
  const salesEligible =
    d.salesEligible === undefined ? computedEligible : d.salesEligible && computedEligible;

  if (typeof d.venueId !== 'string' || !isUUID(d.venueId)) {
    return null;
  }
  if (!isNonEmptyString(d.venueName)) {
    return null;
  }
  if (typeof d.timeSlotId !== 'string' || !isUUID(d.timeSlotId)) {
    return null;
  }
  if (
    !isNonEmptyString(d.slotDate) ||
    !isNonEmptyString(d.startTime) ||
    !isNonEmptyString(d.endTime)
  ) {
    return null;
  }

  let salesStartAt: string | null | undefined;
  if (d.salesStartAt !== undefined) {
    if (d.salesStartAt === null) {
      salesStartAt = null;
    } else if (typeof d.salesStartAt === 'string' && !Number.isNaN(Date.parse(d.salesStartAt))) {
      salesStartAt = d.salesStartAt;
    } else {
      return null;
    }
  }

  let venueCity: string | null | undefined;
  if (d.venueCity !== undefined) {
    if (d.venueCity === null) {
      venueCity = null;
    } else if (typeof d.venueCity === 'string') {
      const trimmed = d.venueCity.trim();
      venueCity = trimmed.length > 0 ? trimmed : null;
    } else {
      return null;
    }
  }

  return {
    sessionId: d.sessionId,
    eventId: d.eventId,
    tenantId: d.tenantId,
    eventTitle: d.eventTitle,
    eventCategory: d.eventCategory as EventCategory,
    ticketPrice: d.ticketPrice,
    sessionRevision: d.sessionRevision,
    eventStatus: d.eventStatus as UpstreamEventStatus,
    sessionStatus: d.sessionStatus as UpstreamSessionStatus,
    eventPendingOperation,
    sessionPendingOperation,
    salesEligible,
    ...(salesStartAt !== undefined ? { salesStartAt } : {}),
    venueId: d.venueId,
    venueName: d.venueName,
    ...(venueCity !== undefined ? { venueCity } : {}),
    timeSlotId: d.timeSlotId,
    slotDate: d.slotDate,
    startTime: d.startTime,
    endTime: d.endTime,
  };
}

@Injectable()
export class EventManagementClientService {
  private readonly logger = new Logger(EventManagementClientService.name);

  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  /**
   * Fetches authoritative Event/Session ticketing context from Event Management.
   * Fails closed with 503 on outage, timeout, malformed envelope, or invalid payload.
   * Maps HTTP 404 to SESSION_NOT_FOUND.
   */
  async getSessionTicketingContext(sessionId: string): Promise<SessionTicketingContext> {
    const baseUrl = this.configService.get('EVENT_MANAGEMENT_SERVICE_URL', {
      infer: true,
    });
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    const payload = await fetchJsonWithTimeout({
      url: `${baseUrl}/api/v1/internal/sessions/${encodeURIComponent(sessionId)}/ticketing-context`,
      init: {
        method: 'GET',
        headers: {
          [INTERNAL_SERVICE_KEY_HEADER]: internalServiceKey,
        },
      },
      timeoutMs,
      logger: this.logger,
      operationLabel: 'Event Management session ticketing-context',
      unavailableCode: ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
      unavailableMessage:
        'Unable to verify session status with Event Management Service at this time',
      statusExceptions: {
        [HttpStatus.NOT_FOUND]: {
          code: ERROR_CODES.SESSION_NOT_FOUND,
          message: 'Session was not found',
          status: HttpStatus.NOT_FOUND,
        },
      },
    });

    if (
      typeof payload !== 'object' ||
      payload === null ||
      (payload as Record<string, unknown>).success !== true
    ) {
      this.logger.error(
        'Event Management ticketing-context response envelope was malformed.',
      );
      throw new AppException(
        ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
        'Received malformed response envelope from Event Management Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const validated = validateTicketingContextPayload(
      (payload as Record<string, unknown>).data,
      sessionId,
    );
    if (!validated) {
      this.logger.error(
        'Event Management ticketing-context payload failed schema validation.',
      );
      throw new AppException(
        ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
        'Received invalid session ticketing context from Event Management Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return validated;
  }

  /**
   * Batch fetches read-only session metadata in chunks of 500.
   * Degrades gracefully (returns partial/empty map) on transient errors.
   */
  async getBatchSessionMetadata(
    sessionIds: readonly string[],
  ): Promise<Map<string, SessionBatchMetadataItem>> {
    const result = new Map<string, SessionBatchMetadataItem>();
    const uniqueIds = [...new Set(sessionIds.filter((id) => isUUID(id, '4')))];
    if (uniqueIds.length === 0) {
      return result;
    }

    const baseUrl = this.configService.get('EVENT_MANAGEMENT_SERVICE_URL', {
      infer: true,
    });
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    for (let i = 0; i < uniqueIds.length; i += 500) {
      const chunk = uniqueIds.slice(i, i + 500);
      try {
        const payload = await fetchJsonWithTimeout({
          url: `${baseUrl}/api/v1/internal/sessions/batch-metadata`,
          init: {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              [INTERNAL_SERVICE_KEY_HEADER]: internalServiceKey,
            },
            body: JSON.stringify({ sessionIds: chunk }),
          },
          timeoutMs,
          logger: this.logger,
          operationLabel: 'Event Management batch session metadata',
          unavailableCode: ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
          unavailableMessage: 'Unable to fetch batch session metadata',
        });

        const data = (payload as Record<string, unknown> | null)?.data as
          | Record<string, unknown>
          | undefined;
        const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
        for (const raw of sessions) {
          if (typeof raw !== 'object' || raw === null) {
            continue;
          }
          const rec = raw as Record<string, unknown>;
          if (
            typeof rec.sessionId !== 'string' ||
            typeof rec.eventId !== 'string' ||
            typeof rec.tenantId !== 'string' ||
            typeof rec.eventTitle !== 'string'
          ) {
            continue;
          }
          result.set(rec.sessionId, {
            sessionId: rec.sessionId,
            eventId: rec.eventId,
            tenantId: rec.tenantId,
            eventTitle: rec.eventTitle,
            eventCategory: typeof rec.eventCategory === 'string' ? rec.eventCategory : '',
            eventStatus: typeof rec.eventStatus === 'string' ? rec.eventStatus : '',
            sessionStatus: typeof rec.sessionStatus === 'string' ? rec.sessionStatus : '',
            salesStartAt: typeof rec.salesStartAt === 'string' ? rec.salesStartAt : null,
            venueId: typeof rec.venueId === 'string' ? rec.venueId : '',
            venueName: typeof rec.venueName === 'string' ? rec.venueName : '',
            venueCity: typeof rec.venueCity === 'string' ? rec.venueCity : null,
            timeSlotId: typeof rec.timeSlotId === 'string' ? rec.timeSlotId : '',
            slotDate: typeof rec.slotDate === 'string' ? rec.slotDate : '',
            startTime: typeof rec.startTime === 'string' ? rec.startTime : '',
            endTime: typeof rec.endTime === 'string' ? rec.endTime : '',
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Event Management batch-metadata degraded gracefully for chunk starting at ${i}: ${message}`,
        );
      }
    }

    return result;
  }

  /**
   * Lists authoritative tenant sessions within [from, to] session dates via Event Management's
   * internal endpoint. Degrades gracefully to [] on transient errors.
   */
  async listTenantSessionsByDateRange(
    tenantId: string,
    from: string,
    to: string,
    eventId?: string,
  ): Promise<SessionBatchMetadataItem[]> {
    if (!isUUID(tenantId, '4')) {
      return [];
    }
    if (eventId !== undefined && !isUUID(eventId, '4')) {
      return [];
    }

    const baseUrl = this.configService.get('EVENT_MANAGEMENT_SERVICE_URL', {
      infer: true,
    });
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    try {
      const payload = await fetchJsonWithTimeout({
        url: `${baseUrl}/api/v1/internal/sessions/tenant-by-date-range`,
        init: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [INTERNAL_SERVICE_KEY_HEADER]: internalServiceKey,
          },
          body: JSON.stringify({
            tenantId,
            from,
            to,
            ...(eventId ? { eventId } : {}),
          }),
        },
        timeoutMs,
        logger: this.logger,
        operationLabel: 'Event Management tenant sessions by date range',
        unavailableCode: ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
        unavailableMessage: 'Unable to fetch tenant sessions by date range',
      });

      const data = (payload as Record<string, unknown> | null)?.data as
        | Record<string, unknown>
        | undefined;
      const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
      const result: SessionBatchMetadataItem[] = [];

      for (const raw of sessions) {
        if (typeof raw !== 'object' || raw === null) {
          continue;
        }
        const rec = raw as Record<string, unknown>;
        if (
          typeof rec.sessionId !== 'string' ||
          typeof rec.eventId !== 'string' ||
          typeof rec.tenantId !== 'string' ||
          rec.tenantId !== tenantId ||
          typeof rec.eventTitle !== 'string'
        ) {
          continue;
        }
        result.push({
          sessionId: rec.sessionId,
          eventId: rec.eventId,
          tenantId: rec.tenantId,
          eventTitle: rec.eventTitle,
          eventCategory: typeof rec.eventCategory === 'string' ? rec.eventCategory : '',
          eventStatus: typeof rec.eventStatus === 'string' ? rec.eventStatus : '',
          sessionStatus: typeof rec.sessionStatus === 'string' ? rec.sessionStatus : '',
          salesStartAt: typeof rec.salesStartAt === 'string' ? rec.salesStartAt : null,
          venueId: typeof rec.venueId === 'string' ? rec.venueId : '',
          venueName: typeof rec.venueName === 'string' ? rec.venueName : '',
          venueCity: typeof rec.venueCity === 'string' ? rec.venueCity : null,
          timeSlotId: typeof rec.timeSlotId === 'string' ? rec.timeSlotId : '',
          slotDate: typeof rec.slotDate === 'string' ? rec.slotDate : '',
          startTime: typeof rec.startTime === 'string' ? rec.startTime : '',
          endTime: typeof rec.endTime === 'string' ? rec.endTime : '',
        });
      }

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Event Management listTenantSessionsByDateRange degraded gracefully: ${message}`,
      );
      return [];
    }
  }

  /**
   * Lists tenant events using the caller's Authorization header so dashboard analytics
   * can include zero-sales events. Event Management returns a raw EventResponse[] array
   * wrapped in the standard { success: true, data: [...] } envelope.
   * Degrades gracefully to [] on errors.
   */
  async listTenantEventsForAnalytics(
    tenantId: string,
    authorizationHeader?: string,
  ): Promise<TenantEventSummaryItem[]> {
    if (!authorizationHeader) {
      return [];
    }

    const baseUrl = this.configService.get('EVENT_MANAGEMENT_SERVICE_URL', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    try {
      const payload = await fetchJsonWithTimeout({
        url: `${baseUrl}/api/v1/tenants/${encodeURIComponent(tenantId)}/events`,
        init: {
          method: 'GET',
          headers: {
            Authorization: authorizationHeader,
          },
        },
        timeoutMs,
        logger: this.logger,
        operationLabel: 'Event Management tenant events for analytics',
        unavailableCode: ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
        unavailableMessage: 'Unable to fetch tenant events for analytics',
      });

      const envelope = payload as Record<string, unknown> | null;
      if (!envelope || envelope.success !== true || !Array.isArray(envelope.data)) {
        return [];
      }

      const events: TenantEventSummaryItem[] = [];
      for (const raw of envelope.data) {
        if (typeof raw !== 'object' || raw === null) {
          continue;
        }
        const rec = raw as Record<string, unknown>;
        if (typeof rec.id === 'string' && typeof rec.title === 'string') {
          events.push({
            id: rec.id,
            title: rec.title,
            category: typeof rec.category === 'string' ? rec.category : '',
            status: typeof rec.status === 'string' ? rec.status : '',
          });
        }
      }

      return events;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Event Management listTenantEventsForAnalytics degraded gracefully: ${message}`,
      );
      return [];
    }
  }
}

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
  eventStatus: UpstreamEventStatus;
  sessionStatus: UpstreamSessionStatus;
  eventPendingOperation: UpstreamEventPendingOperation | null;
  sessionPendingOperation: UpstreamSessionPendingOperation | null;
  salesEligible: boolean;
  venueId: string;
  venueName: string;
  timeSlotId: string;
  slotDate: string;
  startTime: string;
  endTime: string;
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

  return {
    sessionId: d.sessionId,
    eventId: d.eventId,
    tenantId: d.tenantId,
    eventTitle: d.eventTitle,
    eventCategory: d.eventCategory as EventCategory,
    ticketPrice: d.ticketPrice,
    eventStatus: d.eventStatus as UpstreamEventStatus,
    sessionStatus: d.sessionStatus as UpstreamSessionStatus,
    eventPendingOperation,
    sessionPendingOperation,
    salesEligible,
    venueId: d.venueId,
    venueName: d.venueName,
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
}

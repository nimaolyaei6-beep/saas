import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { fetchJsonWithTimeout } from '../common/utils/http-client.util.js';
import type { AppEnvConfig } from '../config/env.validation.js';

export const TICKETING_SEAT_STATUSES = ['AVAILABLE', 'RESERVED', 'SOLD'] as const;
export type TicketingSeatStatus = (typeof TICKETING_SEAT_STATUSES)[number];

export interface SessionInventorySummary {
  sessionId: string;
  tenantId: string;
  salesOpen: boolean;
  totalSeats: number;
  availableSeats: number;
  reservedSeats: number;
  soldSeats: number;
  isSoldOut: boolean;
}

/**
 * Computes whether a session is genuinely sold out:
 * - salesOpen must be true (not closed/pending)
 * - totalSeats must be > 0 (empty inventory is NEVER sold out)
 * - availableSeats === 0 AND reservedSeats === 0 AND soldSeats === totalSeats
 */
export function evaluateSoldOutStatus(summary: {
  salesOpen: boolean;
  totalSeats: number;
  availableSeats: number;
  reservedSeats: number;
  soldSeats: number;
}): boolean {
  return (
    summary.salesOpen === true &&
    summary.totalSeats > 0 &&
    summary.availableSeats === 0 &&
    summary.reservedSeats === 0 &&
    summary.soldSeats === summary.totalSeats
  );
}

export function validateSessionSeatsInventoryPayload(
  rawData: unknown,
  expectedSessionId: string,
): SessionInventorySummary | null {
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
  if (typeof d.tenantId !== 'string' || !isUUID(d.tenantId)) {
    return null;
  }
  if (typeof d.salesOpen !== 'boolean') {
    return null;
  }
  if (!Array.isArray(d.seats)) {
    return null;
  }

  let availableSeats = 0;
  let reservedSeats = 0;
  let soldSeats = 0;

  for (const rawSeat of d.seats) {
    if (typeof rawSeat !== 'object' || rawSeat === null) {
      return null;
    }
    const status = (rawSeat as Record<string, unknown>).status;
    if (
      typeof status !== 'string' ||
      !(TICKETING_SEAT_STATUSES as readonly string[]).includes(status)
    ) {
      return null;
    }
    if (status === 'AVAILABLE') {
      availableSeats += 1;
    } else if (status === 'RESERVED') {
      reservedSeats += 1;
    } else {
      soldSeats += 1;
    }
  }

  const totalSeats = d.seats.length;
  const counts = {
    salesOpen: d.salesOpen,
    totalSeats,
    availableSeats,
    reservedSeats,
    soldSeats,
  };

  return {
    sessionId: d.sessionId,
    tenantId: d.tenantId,
    ...counts,
    isSoldOut: evaluateSoldOutStatus(counts),
  };
}

@Injectable()
export class TicketingClientService {
  private readonly logger = new Logger(TicketingClientService.name);

  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  /**
   * Queries Ticketing's existing public session-seats endpoint (no dedicated internal
   * inventory summary endpoint exists in Ticketing v1) and validates inventory counts.
   * Fails closed with 503 on outage, timeout, malformed envelope, or invalid payload.
   */
  async getSessionInventorySummary(sessionId: string): Promise<SessionInventorySummary> {
    const baseUrl = this.configService.get('TICKETING_SERVICE_URL', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    const payload = await fetchJsonWithTimeout({
      url: `${baseUrl}/api/v1/public/sessions/${encodeURIComponent(sessionId)}/seats`,
      init: {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      },
      timeoutMs,
      logger: this.logger,
      operationLabel: 'Ticketing public session-seats inventory',
      unavailableCode: ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
      unavailableMessage:
        'Unable to verify session inventory with Ticketing Service at this time',
      statusExceptions: {
        [HttpStatus.NOT_FOUND]: {
          code: ERROR_CODES.SESSION_NOT_FOUND,
          message: 'Session inventory was not found',
          status: HttpStatus.NOT_FOUND,
        },
      },
    });

    if (
      typeof payload !== 'object' ||
      payload === null ||
      (payload as Record<string, unknown>).success !== true
    ) {
      this.logger.error('Ticketing session-seats response envelope was malformed.');
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Received malformed response envelope from Ticketing Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const validated = validateSessionSeatsInventoryPayload(
      (payload as Record<string, unknown>).data,
      sessionId,
    );
    if (!validated) {
      this.logger.error('Ticketing session-seats payload failed schema validation.');
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Received invalid session inventory payload from Ticketing Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return validated;
  }
}

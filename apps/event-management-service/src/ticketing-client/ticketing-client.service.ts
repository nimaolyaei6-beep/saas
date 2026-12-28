import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { INTERNAL_SERVICE_KEY_HEADER } from '../identity-client/identity-client.service.js';

export interface TicketingSeatSnapshot {
  seatId: string;
  rowLabel: string;
  seatNumber: number;
}

export interface TicketingSessionInventoryPayload {
  sessionId: string;
  seats: TicketingSeatSnapshot[];
}

export interface TicketingCloseSalesSessionPayload {
  sessionId: string;
  seats?: TicketingSeatSnapshot[];
}

function createAbortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function isAbortFailure(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError');
}

async function readJsonWithAbort(response: Response, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) {
    throw createAbortError();
  }

  const jsonPromise = response.json();
  jsonPromise.catch(() => undefined);

  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      jsonPromise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(createAbortError());
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

@Injectable()
export class TicketingClientService {
  private readonly logger = new Logger(TicketingClientService.name);

  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  async syncSessionInventory(
    sessions: TicketingSessionInventoryPayload[],
  ): Promise<void> {
    if (sessions.length === 0) {
      return;
    }

    await this.sendInternalRequest(
      '/api/v1/internal/sessions/inventory',
      'PUT',
      { sessions },
      'sync-session-inventory',
    );
  }

  async closeSessionSales(
    sessions: TicketingCloseSalesSessionPayload[],
    reason: string,
  ): Promise<void> {
    if (sessions.length === 0) {
      return;
    }

    await this.sendInternalRequest(
      '/api/v1/internal/sessions/close-sales',
      'POST',
      { sessions, reason },
      'close-session-sales',
    );
  }

  async retireSessionInventory(
    sessionId: string,
    seats: TicketingSeatSnapshot[],
    reason: string,
  ): Promise<void> {
    await this.sendInternalRequest(
      `/api/v1/internal/sessions/${encodeURIComponent(sessionId)}/retire-inventory`,
      'POST',
      { seats, reason },
      'retire-session-inventory',
    );
  }

  private async sendInternalRequest(
    path: string,
    method: 'PUT' | 'POST',
    body: unknown,
    operationLabel: string,
  ): Promise<Record<string, unknown>> {
    const baseUrl = this.configService.get('TICKETING_SERVICE_URL', { infer: true });
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let response: Response;
      try {
        response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            [INTERNAL_SERVICE_KEY_HEADER]: internalServiceKey,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (error) {
        const reason = isAbortFailure(error, controller.signal) ? 'timeout' : 'network error';
        this.logger.error(`Ticketing ${operationLabel} request failed (${reason}).`);
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Unable to synchronize session state with Ticketing Service at this time',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      if (response.status === HttpStatus.CONFLICT) {
        let message = 'Ticketing Service rejected the inventory operation due to a conflict';
        try {
          const parsed = (await readJsonWithAbort(response, controller.signal)) as Record<
            string,
            unknown
          >;
          const errObj = parsed?.error as Record<string, unknown> | undefined;
          if (typeof errObj?.message === 'string') {
            message = errObj.message;
          }
        } catch {
          // Keep default conflict message
        }
        throw new AppException(ERROR_CODES.CONFLICT, message, HttpStatus.CONFLICT);
      }

      if (!response.ok) {
        this.logger.error(
          `Ticketing ${operationLabel} returned unexpected HTTP status ${response.status}.`,
        );
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Unable to synchronize session state with Ticketing Service at this time',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      let payload: unknown;
      try {
        payload = await readJsonWithAbort(response, controller.signal);
      } catch (error) {
        const reason = isAbortFailure(error, controller.signal) ? 'timeout' : 'invalid JSON';
        this.logger.error(`Ticketing ${operationLabel} response failed (${reason}).`);
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Received invalid response from Ticketing Service',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      if (
        typeof payload !== 'object' ||
        payload === null ||
        (payload as Record<string, unknown>).success !== true ||
        typeof (payload as Record<string, unknown>).data !== 'object' ||
        (payload as Record<string, unknown>).data === null
      ) {
        this.logger.error(`Ticketing ${operationLabel} response envelope was malformed.`);
        throw new AppException(
          ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
          'Received malformed response envelope from Ticketing Service',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      return (payload as Record<string, unknown>).data as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
    }
  }
}

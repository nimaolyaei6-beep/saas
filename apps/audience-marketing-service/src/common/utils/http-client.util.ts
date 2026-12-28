import { HttpStatus, type Logger } from '@nestjs/common';
import type { ErrorCode } from '../constants/error-codes.js';
import { AppException } from '../exceptions/app.exception.js';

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

export interface HttpStatusErrorMapping {
  code: ErrorCode;
  message: string;
  status: HttpStatus;
}

export interface BoundedFetchJsonOptions {
  url: string;
  init: Omit<RequestInit, 'signal'>;
  timeoutMs: number;
  logger: Logger;
  operationLabel: string;
  unavailableCode: ErrorCode;
  unavailableMessage: string;
  statusExceptions?: Partial<Record<number, HttpStatusErrorMapping>>;
}

/**
 * Executes an HTTP request with a bounded timeout covering both response headers
 * and JSON body parsing. Fails closed with HTTP 503 on transport, timeout,
 * unexpected HTTP status, or malformed JSON failures.
 */
export async function fetchJsonWithTimeout(
  options: BoundedFetchJsonOptions,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetch(options.url, {
        ...options.init,
        signal: controller.signal,
      });
    } catch (error) {
      const reason = isAbortFailure(error, controller.signal) ? 'timeout' : 'network error';
      options.logger.error(`${options.operationLabel} request failed (${reason}).`);
      throw new AppException(
        options.unavailableCode,
        options.unavailableMessage,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const mapped = options.statusExceptions?.[response.status];
    if (mapped) {
      throw new AppException(mapped.code, mapped.message, mapped.status);
    }

    if (!response.ok) {
      options.logger.error(
        `${options.operationLabel} returned unexpected HTTP status ${response.status}.`,
      );
      throw new AppException(
        options.unavailableCode,
        options.unavailableMessage,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    try {
      return await readJsonWithAbort(response, controller.signal);
    } catch (error) {
      if (isAbortFailure(error, controller.signal)) {
        options.logger.error(`${options.operationLabel} request failed (timeout).`);
        throw new AppException(
          options.unavailableCode,
          options.unavailableMessage,
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      options.logger.error(`${options.operationLabel} response was not valid JSON.`);
      throw new AppException(
        options.unavailableCode,
        'Received invalid response from downstream service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  } finally {
    clearTimeout(timer);
  }
}

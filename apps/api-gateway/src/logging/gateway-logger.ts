import { Logger } from '@nestjs/common';

export type GatewayLogOutcome =
  | 'ok'
  | 'upstream_error'
  | 'upstream_unavailable'
  | 'upstream_timeout'
  | 'blocked_internal'
  | 'invalid_path'
  | 'not_found'
  | 'preflight';

export interface GatewayRequestLogEntry {
  requestId: string;
  method: string;
  service: string;
  route: string;
  statusCode: number;
  durationMs: number;
  outcome: GatewayLogOutcome;
}

/**
 * Structured, sanitized request logger.
 *
 * Intentionally accepts ONLY safe metadata fields so Authorization headers,
 * cookies, passwords, x-internal-service-key, query strings, bodies, secrets,
 * and internal upstream hostnames can never be emitted to logs.
 */
export class GatewayLogger {
  private readonly logger = new Logger('ApiGateway');

  logRequest(entry: GatewayRequestLogEntry): void {
    const payload = JSON.stringify({
      event: 'gateway_request',
      requestId: entry.requestId,
      method: entry.method,
      service: entry.service,
      route: entry.route,
      statusCode: entry.statusCode,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      outcome: entry.outcome,
    });

    if (entry.statusCode >= 500) {
      this.logger.error(payload);
    } else if (entry.statusCode >= 400) {
      this.logger.warn(payload);
    } else {
      this.logger.log(payload);
    }
  }
}

export function classifyUpstreamError(error: unknown): {
  statusCode: number;
  code: 'UPSTREAM_TIMEOUT' | 'UPSTREAM_UNAVAILABLE';
  message: string;
  outcome: 'upstream_timeout' | 'upstream_unavailable';
} {
  const errObj =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown; name?: unknown })
      : {};
  const errCode = typeof errObj.code === 'string' ? errObj.code.toUpperCase() : '';
  const errName = typeof errObj.name === 'string' ? errObj.name.toUpperCase() : '';

  if (
    errCode === 'ETIMEDOUT' ||
    errCode === 'ESOCKETTIMEDOUT' ||
    errCode === 'ERR_PROXY_TIMEOUT' ||
    errName === 'ABORTERROR'
  ) {
    return {
      statusCode: 504,
      code: 'UPSTREAM_TIMEOUT',
      message: 'The upstream service did not respond in time.',
      outcome: 'upstream_timeout',
    };
  }

  return {
    statusCode: 502,
    code: 'UPSTREAM_UNAVAILABLE',
    message: 'The upstream service is temporarily unavailable.',
    outcome: 'upstream_unavailable',
  };
}

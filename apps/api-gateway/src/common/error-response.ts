import type { Response } from 'express';

export const GATEWAY_ERROR_CODES = {
  INVALID_REQUEST_PATH: 'INVALID_REQUEST_PATH',
  FORBIDDEN_INTERNAL_ROUTE: 'FORBIDDEN_INTERNAL_ROUTE',
  ROUTE_NOT_FOUND: 'ROUTE_NOT_FOUND',
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  UPSTREAM_TIMEOUT: 'UPSTREAM_TIMEOUT',
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
} as const;

export type GatewayErrorCode =
  (typeof GATEWAY_ERROR_CODES)[keyof typeof GATEWAY_ERROR_CODES];

export interface GatewayErrorEnvelope {
  success: false;
  error: {
    code: GatewayErrorCode;
    message: string;
  };
  timestamp: string;
  path: string;
}

export function buildGatewayErrorEnvelope(
  code: GatewayErrorCode,
  message: string,
  path: string,
): GatewayErrorEnvelope {
  return {
    success: false,
    error: {
      code,
      message,
    },
    timestamp: new Date().toISOString(),
    path,
  };
}

export function sendGatewayError(
  res: Response,
  statusCode: number,
  code: GatewayErrorCode,
  message: string,
  path: string,
): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  const payload = buildGatewayErrorEnvelope(code, message, path);
  res.status(statusCode).json(payload);
}

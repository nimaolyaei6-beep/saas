import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export interface RequestWithGatewayMeta extends Request {
  gatewayRequestId?: string;
  gatewayStartMs?: number;
  gatewayService?: string;
  gatewayRouteTemplate?: string;
  gatewayUpstreamTargetUrl?: string;
  gatewayOutcome?: string;
  gatewayTimedOut?: boolean;
}

/**
 * Validates an incoming x-request-id header value.
 * Accepts only safe ASCII identifier characters up to 128 characters.
 */
export function resolveRequestId(rawHeader: string | string[] | undefined): string {
  if (typeof rawHeader === 'string') {
    const trimmed = rawHeader.trim();
    if (REQUEST_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

export function requestIdMiddleware(
  req: RequestWithGatewayMeta,
  res: Response,
  next: NextFunction,
): void {
  const requestId = resolveRequestId(req.headers[REQUEST_ID_HEADER]);
  req.gatewayRequestId = requestId;
  req.gatewayStartMs = Date.now();
  req.headers[REQUEST_ID_HEADER] = requestId;
  res.setHeader(REQUEST_ID_HEADER, requestId);
  next();
}

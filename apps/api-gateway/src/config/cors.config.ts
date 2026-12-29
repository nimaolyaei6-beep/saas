import type { NextFunction, Request, Response } from 'express';

export const GATEWAY_CORS_ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'Accept',
  'x-request-id',
  'x-mock-payment-outcome',
] as const;

export const GATEWAY_CORS_EXPOSED_HEADERS = ['x-request-id'] as const;

export const GATEWAY_CORS_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
] as const;

export interface GatewayCorsOptions {
  origin: string[] | false;
  credentials: boolean;
  methods: string[];
  allowedHeaders: string[];
  exposedHeaders: string[];
  preflightContinue: boolean;
  optionsSuccessStatus: number;
}

/**
 * Builds centralized Gateway CORS options.
 * - Credentials are enabled ONLY when explicit non-wildcard origins are configured.
 * - `x-internal-service-key` is intentionally omitted from allowed headers.
 * - `x-mock-payment-outcome` is permitted so non-prod Ticketing tests work through the Gateway.
 */
export function buildGatewayCorsOptions(configuredOrigins: readonly string[]): GatewayCorsOptions {
  const safeOrigins = configuredOrigins
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== '*');

  return {
    origin: safeOrigins.length > 0 ? safeOrigins : false,
    credentials: safeOrigins.length > 0,
    methods: [...GATEWAY_CORS_METHODS],
    allowedHeaders: [...GATEWAY_CORS_ALLOWED_HEADERS],
    exposedHeaders: [...GATEWAY_CORS_EXPOSED_HEADERS],
    preflightContinue: false,
    optionsSuccessStatus: 204,
  };
}

/**
 * Deterministic Express CORS middleware mounted strictly before the proxy dispatcher
 * so browser preflight OPTIONS requests are always handled at the Gateway and never
 * forwarded to upstream microservices.
 */
export function createGatewayCorsMiddleware(configuredOrigins: readonly string[]) {
  const options = buildGatewayCorsOptions(configuredOrigins);
  const allowedOriginSet = new Set(Array.isArray(options.origin) ? options.origin : []);
  const methodsHeader = options.methods.join(', ');
  const allowedHeadersHeader = options.allowedHeaders.join(', ');
  const exposedHeadersHeader = options.exposedHeaders.join(', ');

  return (req: Request, res: Response, next: NextFunction): void => {
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const isAllowedOrigin = requestOrigin.length > 0 && allowedOriginSet.has(requestOrigin);

    if (requestOrigin.length > 0) {
      res.vary('Origin');
    }

    if (isAllowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      if (options.credentials) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
      }
      res.setHeader('Access-Control-Expose-Headers', exposedHeadersHeader);
    }

    if (req.method === 'OPTIONS') {
      if (isAllowedOrigin) {
        res.setHeader('Access-Control-Allow-Methods', methodsHeader);
        res.setHeader('Access-Control-Allow-Headers', allowedHeadersHeader);
      }
      res.status(options.optionsSuccessStatus).end();
      return;
    }

    next();
  };
}

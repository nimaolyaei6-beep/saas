import type { NextFunction, Response } from 'express';
import {
  GATEWAY_ERROR_CODES,
  sendGatewayError,
} from '../common/error-response.js';
import type { GatewayLogger, GatewayLogOutcome } from '../logging/gateway-logger.js';
import type { RequestWithGatewayMeta } from '../middleware/request-id.js';
import { inspectAndNormalizeRequestUrl, toSafeLogPath } from '../routing/path-security.js';
import type { RouteMatcher } from '../routing/route-matcher.js';
import { INTERNAL_SERVICE_KEY_HEADER, type ProxyService } from './proxy.service.js';

export interface GatewayProxyMiddlewareOptions {
  routeMatcher: RouteMatcher;
  proxyService: ProxyService;
  gatewayLogger: GatewayLogger;
  swaggerEnabled: boolean;
}

/**
 * Primary API Gateway dispatch middleware.
 *
 * Mounted directly on the Express instance with `bodyParser: false` BEFORE any
 * body-consuming middleware so request bodies stream byte-for-byte to upstreams.
 */
export function createGatewayProxyMiddleware(options: GatewayProxyMiddlewareOptions) {
  const { routeMatcher, proxyService, gatewayLogger, swaggerEnabled } = options;

  return (req: RequestWithGatewayMeta, res: Response, next: NextFunction): void => {
    const startMs = req.gatewayStartMs ?? Date.now();
    const requestId = req.gatewayRequestId ?? 'unknown';

    // Always strip client-supplied internal service keys immediately.
    delete req.headers[INTERNAL_SERVICE_KEY_HEADER];

    res.once('finish', () => {
      const outcome = (req.gatewayOutcome as GatewayLogOutcome | undefined) ??
        (res.statusCode >= 500
          ? 'upstream_error'
          : res.statusCode >= 400
            ? 'not_found'
            : 'ok');

      gatewayLogger.logRequest({
        requestId,
        method: req.method,
        service: req.gatewayService ?? 'gateway',
        route: req.gatewayRouteTemplate ?? toSafeLogPath(req.originalUrl ?? req.url),
        statusCode: res.statusCode,
        durationMs: Date.now() - startMs,
        outcome,
      });
    });

    const rawUrl = req.originalUrl ?? req.url ?? '/';
    const inspected = inspectAndNormalizeRequestUrl(rawUrl);

    if (!inspected.ok) {
      req.gatewayService = 'gateway';
      req.gatewayRouteTemplate = inspected.sanitizedPath;
      if (inspected.reason === 'INTERNAL_ROUTE_BLOCKED') {
        req.gatewayOutcome = 'blocked_internal';
        sendGatewayError(
          res,
          403,
          GATEWAY_ERROR_CODES.FORBIDDEN_INTERNAL_ROUTE,
          inspected.message,
          inspected.sanitizedPath,
        );
        return;
      }

      req.gatewayOutcome = 'invalid_path';
      sendGatewayError(
        res,
        400,
        GATEWAY_ERROR_CODES.INVALID_REQUEST_PATH,
        inspected.message,
        inspected.sanitizedPath,
      );
      return;
    }

    // Handle Gateway's own /health endpoint via NestJS controller.
    if (req.method === 'GET' && inspected.pathname === '/health') {
      req.gatewayService = 'gateway';
      req.gatewayRouteTemplate = '/health';
      req.gatewayOutcome = 'ok';
      next();
      return;
    }

    // Allow Gateway's own Swagger UI only when explicitly enabled.
    if (
      swaggerEnabled &&
      (inspected.pathname === '/docs' ||
        inspected.pathname.startsWith('/docs/') ||
        inspected.pathname === '/docs-json' ||
        inspected.pathname === '/docs-yaml')
    ) {
      req.gatewayService = 'gateway';
      req.gatewayRouteTemplate = '/docs';
      next();
      return;
    }

    // Match strictly against the explicit route allowlist.
    const matched = routeMatcher.match(req.method, inspected.segments);
    if (!matched) {
      req.gatewayService = inspected.servicePrefix ?? 'gateway';
      req.gatewayRouteTemplate = inspected.pathname;
      req.gatewayOutcome = 'not_found';
      sendGatewayError(
        res,
        404,
        GATEWAY_ERROR_CODES.ROUTE_NOT_FOUND,
        'The requested endpoint does not exist on the API Gateway.',
        inspected.pathname,
      );
      return;
    }

    req.gatewayService = matched.route.service;
    req.gatewayRouteTemplate = matched.route.gatewayPath;
    req.gatewayUpstreamTargetUrl = `${matched.upstreamPathname}${inspected.rawQuery}`;

    const proxyHandler = proxyService.getProxy(matched.route.service);
    void proxyHandler(req, res, next);
  };
}

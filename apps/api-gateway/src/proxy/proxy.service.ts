import { Inject, Injectable } from '@nestjs/common';
import type { ClientRequest, IncomingMessage, ServerResponse } from 'node:http';
import { createProxyMiddleware, type RequestHandler } from 'http-proxy-middleware';
import type { Response } from 'express';
import { sendGatewayError } from '../common/error-response.js';
import {
  GATEWAY_CONFIG,
  getUpstreamUrlMap,
  type GatewayEnvConfig,
} from '../config/env.validation.js';
import { classifyUpstreamError } from '../logging/gateway-logger.js';
import {
  REQUEST_ID_HEADER,
  type RequestWithGatewayMeta,
} from '../middleware/request-id.js';
import { GATEWAY_SERVICES, type GatewayServiceId } from '../routing/route.types.js';

export const INTERNAL_SERVICE_KEY_HEADER = 'x-internal-service-key';

@Injectable()
export class ProxyService {
  private readonly proxies = new Map<GatewayServiceId, RequestHandler>();

  constructor(@Inject(GATEWAY_CONFIG) config: GatewayEnvConfig) {
    const upstreamUrls = getUpstreamUrlMap(config);

    for (const service of GATEWAY_SERVICES) {
      this.proxies.set(
        service,
        this.buildServiceProxy(upstreamUrls[service], config.API_GATEWAY_TIMEOUT_MS),
      );
    }
  }

  getProxy(service: GatewayServiceId): RequestHandler {
    const handler = this.proxies.get(service);
    if (!handler) {
      throw new Error(`No proxy configured for service "${service}".`);
    }
    return handler;
  }

  private buildServiceProxy(target: string, timeoutMs: number): RequestHandler {
    return createProxyMiddleware({
      target,
      changeOrigin: true,
      xfwd: true,
      ws: false,
      autoRewrite: false,
      followRedirects: false,
      timeout: timeoutMs + 5_000,
      proxyTimeout: timeoutMs,
      // Disable default HPM plugins (logger/plain-text error responder/debug) so we
      // strictly emit sanitized JSON error envelopes and sanitized structured logs.
      ejectPlugins: true,
      pathRewrite: (_path, req) => {
        const metaReq = req as RequestWithGatewayMeta;
        return metaReq.gatewayUpstreamTargetUrl ?? '/api/v1/';
      },
      plugins: [
        (proxyServer) => {
          proxyServer.on(
            'proxyReq',
            (proxyReq: ClientRequest, req: IncomingMessage) => {
              // Defense-in-depth: guarantee internal service key is never forwarded.
              proxyReq.removeHeader(INTERNAL_SERVICE_KEY_HEADER);

              const metaReq = req as RequestWithGatewayMeta;
              if (metaReq.gatewayRequestId) {
                proxyReq.setHeader(REQUEST_ID_HEADER, metaReq.gatewayRequestId);
              }

              // httpxy destroys the upstream socket on proxyTimeout, which surfaces as
              // ECONNRESET rather than ETIMEDOUT. Track the timeout explicitly for 504.
              proxyReq.on('timeout', () => {
                metaReq.gatewayTimedOut = true;
              });
            },
          );

          proxyServer.on(
            'proxyRes',
            (proxyRes: IncomingMessage, req: IncomingMessage, res: ServerResponse) => {
              const metaReq = req as RequestWithGatewayMeta;
              // Never expose upstream internal headers or overwrite client request ID.
              if (metaReq.gatewayRequestId && !res.headersSent) {
                res.setHeader(REQUEST_ID_HEADER, metaReq.gatewayRequestId);
              }
              const status = proxyRes.statusCode ?? 200;
              metaReq.gatewayOutcome = status >= 400 ? 'upstream_error' : 'ok';
            },
          );

          proxyServer.on('error', (err: Error, req?: IncomingMessage, res?: ServerResponse | unknown) => {
            const metaReq = req as RequestWithGatewayMeta | undefined;
            const classified = metaReq?.gatewayTimedOut
              ? {
                  statusCode: 504,
                  code: 'UPSTREAM_TIMEOUT' as const,
                  message: 'The upstream service did not respond in time.',
                  outcome: 'upstream_timeout' as const,
                }
              : classifyUpstreamError(err);
            if (metaReq) {
              metaReq.gatewayOutcome = classified.outcome;
            }

            if (res && typeof (res as ServerResponse).writeHead === 'function') {
              const expressRes = res as Response;
              const safePath = metaReq?.gatewayRouteTemplate ?? '/';
              sendGatewayError(
                expressRes,
                classified.statusCode,
                classified.code,
                classified.message,
                safePath,
              );
            }
          });

          proxyServer.on('econnreset', (_err: Error, req?: IncomingMessage, res?: ServerResponse | unknown) => {
            const metaReq = req as RequestWithGatewayMeta | undefined;
            if (metaReq) {
              metaReq.gatewayOutcome = 'upstream_unavailable';
            }
            if (res && typeof (res as ServerResponse).writeHead === 'function') {
              const expressRes = res as Response;
              const safePath = metaReq?.gatewayRouteTemplate ?? '/';
              sendGatewayError(
                expressRes,
                502,
                'UPSTREAM_UNAVAILABLE',
                'The upstream service closed the connection unexpectedly.',
                safePath,
              );
            }
          });
        },
      ],
    });
  }
}

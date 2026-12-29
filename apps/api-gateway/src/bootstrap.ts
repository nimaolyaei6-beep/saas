import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { createGatewayCorsMiddleware } from './config/cors.config.js';
import { GATEWAY_CONFIG, type GatewayEnvConfig } from './config/env.validation.js';
import { GatewayLogger } from './logging/gateway-logger.js';
import { requestIdMiddleware } from './middleware/request-id.js';
import { createGatewayProxyMiddleware } from './proxy/proxy.middleware.js';
import { ProxyService } from './proxy/proxy.service.js';
import { RouteMatcher } from './routing/route-matcher.js';
import { ROUTE_REGISTRY } from './routing/routes.registry.js';
import { buildGatewayOpenApiDocument } from './swagger/gateway-swagger.js';

export async function createGatewayApp(): Promise<INestApplication> {
  // CRITICAL: bodyParser MUST remain false so request bodies stream byte-for-byte
  // directly to upstream microservices without buffering or re-serialization.
  const app = await NestFactory.create(AppModule, {
    bufferLogs: false,
    bodyParser: false,
  });

  app.enableShutdownHooks();

  const config = app.get<GatewayEnvConfig>(GATEWAY_CONFIG);
  const proxyService = app.get(ProxyService);
  const gatewayLogger = app.get(GatewayLogger);
  const routeMatcher = new RouteMatcher(ROUTE_REGISTRY);

  // 1. Security headers (keep CSP strict when Swagger UI is disabled).
  app.use(
    helmet({
      contentSecurityPolicy: config.SWAGGER_ENABLED ? false : undefined,
      crossOriginEmbedderPolicy: false,
    }),
  );

  // 2. Validate or generate x-request-id for every request.
  app.use(requestIdMiddleware);

  // 3. Centralized CORS (handles OPTIONS preflight at the Gateway before proxy dispatch).
  app.use(createGatewayCorsMiddleware(config.CORS_ORIGINS));

  // 4. Strict allowlist proxy dispatch middleware (before any NestJS route handler).
  app.use(
    createGatewayProxyMiddleware({
      routeMatcher,
      proxyService,
      gatewayLogger,
      swaggerEnabled: config.SWAGGER_ENABLED,
    }),
  );

  // 5. Optional Gateway OpenAPI docs driven exclusively by ROUTE_REGISTRY.
  if (config.SWAGGER_ENABLED) {
    const openApiDoc = buildGatewayOpenApiDocument(app, ROUTE_REGISTRY);
    SwaggerModule.setup('docs', app, openApiDoc, {
      swaggerOptions: { persistAuthorization: true },
    });
  }

  return app;
}

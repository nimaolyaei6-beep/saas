import 'reflect-metadata';
import { Logger, RequestMethod, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import type { AppEnvConfig } from './config/env.validation.js';
import { INTERNAL_SERVICE_KEY_HEADER } from './internal/guards/internal-service-key.guard.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: false,
  });

  const configService = app.get<ConfigService<AppEnvConfig, true>>(ConfigService);
  const port = configService.get('IDENTITY_PORT', { infer: true });
  const corsOrigins = configService.get('CORS_ORIGINS', { infer: true });
  const swaggerEnabled = configService.get('SWAGGER_ENABLED', { infer: true });

  app.enableShutdownHooks();
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    }),
  );

  app.enableCors({
    origin: corsOrigins.length > 0 ? corsOrigins : false,
    credentials: corsOrigins.length > 0,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', INTERNAL_SERVICE_KEY_HEADER],
  });

  app.setGlobalPrefix('api/v1', {
    exclude: [{ path: 'health', method: RequestMethod.GET }],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );

  if (swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Identity & Tenant Service API')
      .setDescription(
        'Independent microservice responsible for user accounts, JWT authentication, multi-tenant organizations, memberships, subscription plans, and tenant subscriptions.',
      )
      .setVersion('1.0.0')
      .addBearerAuth()
      .addApiKey(
        {
          type: 'apiKey',
          name: INTERNAL_SERVICE_KEY_HEADER,
          in: 'header',
          description: 'Shared secret for service-to-service internal endpoints',
        },
        'internal-service-key',
      )
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document, {
      swaggerOptions: { persistAuthorization: true },
    });
  }

  const httpInstance = app.getHttpAdapter().getInstance();
  httpInstance.get('/', (_req: unknown, res: { redirect: (code: number, url: string) => void; json: (body: Record<string, string>) => void }) => {
    if (swaggerEnabled) {
      res.redirect(302, '/docs');
      return;
    }
    res.json({
      status: 'ok',
      service: 'identity-service',
      health: '/health',
    });
  });

  await app.listen(port, '0.0.0.0');
  const logger = new Logger('Bootstrap');
  logger.log(`Identity & Tenant Service listening on port ${port}`);
  if (swaggerEnabled) {
    logger.log(`Swagger documentation available at /docs`);
  }
}

bootstrap().catch((error: unknown) => {
  const logger = new Logger('Bootstrap');
  logger.error(
    `Failed to bootstrap Identity & Tenant Service: ${error instanceof Error ? error.message : 'Unknown error'}`,
  );
  process.exit(1);
});

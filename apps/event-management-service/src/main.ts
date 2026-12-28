import 'reflect-metadata';
import { Logger, RequestMethod, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { EVENT_JSON_BODY_LIMIT } from './common/constants/inventory-limits.js';
import type { AppEnvConfig } from './config/env.validation.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: false,
    bodyParser: false,
  });

  const configService = app.get<ConfigService<AppEnvConfig, true>>(ConfigService);
  const port = configService.get('EVENT_MANAGEMENT_PORT', { infer: true });
  const corsOrigins = configService.get('CORS_ORIGINS', { infer: true });
  const swaggerEnabled = configService.get('SWAGGER_ENABLED', { infer: true });

  app.enableShutdownHooks();
  app.use(helmet());
  app.use(express.json({ limit: EVENT_JSON_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: true, limit: EVENT_JSON_BODY_LIMIT }));

  app.enableCors({
    origin: corsOrigins.length > 0 ? corsOrigins : false,
    credentials: corsOrigins.length > 0,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-internal-service-key'],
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
      .setTitle('Event Management Service API')
      .setDescription(
        'Independent microservice responsible for system catalog and tenant-owned venues, physical seats, events, predefined non-overlapping time slots, and session scheduling. Uses Identity Service for JWT authentication, tenant context, and dynamic active-event plan quotas. Integrates with Ticketing Service for session seat inventory sync, sales closure, and retirement.',
      )
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document, {
      swaggerOptions: { persistAuthorization: true },
    });
  }

  await app.listen(port, '0.0.0.0');
  const logger = new Logger('Bootstrap');
  logger.log(`Event Management Service listening on port ${port}`);
  if (swaggerEnabled) {
    logger.log('Swagger documentation available at /docs');
  }
}

bootstrap().catch((error: unknown) => {
  const logger = new Logger('Bootstrap');
  logger.error(
    `Failed to bootstrap Event Management Service: ${error instanceof Error ? error.message : 'Unknown error'}`,
  );
  process.exit(1);
});

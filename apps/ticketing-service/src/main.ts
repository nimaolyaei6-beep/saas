import 'reflect-metadata';
import { Logger, RequestMethod, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import type { AppEnvConfig } from './config/env.validation.js';
import { INTERNAL_SERVICE_KEY_HEADER } from './identity-client/identity-client.service.js';
import { TICKETING_JSON_BODY_LIMIT } from './session-seats/dto/session-seat.dto.js';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    bodyParser: false,
  });

  app.enableShutdownHooks();

  const configService = app.get(ConfigService<AppEnvConfig, true>);
  const port = configService.get('TICKETING_PORT', { infer: true });
  const corsOrigins = configService.get('CORS_ORIGINS', { infer: true });
  const swaggerEnabled = configService.get('SWAGGER_ENABLED', { infer: true });

  app.use(helmet());
  app.use(express.json({ limit: TICKETING_JSON_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: true, limit: TICKETING_JSON_BODY_LIMIT }));

  app.enableCors({
    origin: corsOrigins.length > 0 ? corsOrigins : false,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      INTERNAL_SERVICE_KEY_HEADER,
      'x-mock-payment-outcome',
    ],
  });

  app.setGlobalPrefix('api/v1', {
    exclude: [{ path: 'health', method: RequestMethod.GET }],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: false,
      },
    }),
  );

  if (swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Event SaaS — Ticketing Service')
      .setDescription(
        'Owns ticketing_db (session_seats, orders, order_items, payments). Handles atomic 10-minute seat reservations, mock payment execution, sales closure tombstones, tenant sales reporting, and OrderPaid v1 RabbitMQ publishing via transactional outbox columns on payments.',
      )
      .setVersion('1.0.0')
      .addBearerAuth()
      .addApiKey(
        {
          type: 'apiKey',
          name: INTERNAL_SERVICE_KEY_HEADER,
          in: 'header',
        },
        'internal-service-key',
      )
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  await app.listen(port, '0.0.0.0');
  logger.log(`Ticketing Service listening on http://0.0.0.0:${port}`);
}

bootstrap().catch((error) => {
  const logger = new Logger('Bootstrap');
  logger.error(
    `Ticketing Service failed to start: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});

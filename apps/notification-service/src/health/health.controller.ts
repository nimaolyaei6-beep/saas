import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator.js';
import { PrismaService } from '../database/prisma.service.js';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @ApiOperation({
    summary: 'Service and notification_db readiness check',
    description:
      'Checks local notification_db connectivity only. Never depends on RabbitMQ or downstream HTTP services.',
  })
  async check(@Res({ passthrough: true }) res: Response) {
    const dbReady = await this.prisma.checkReadiness();
    const status = dbReady ? 'ok' : 'degraded';
    if (!dbReady) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
    }

    const body: Record<string, unknown> = {
      status,
      service: 'notification-service',
      database: dbReady ? 'up' : 'down',
      timestamp: new Date().toISOString(),
    };

    if (dbReady && process.env.NODE_ENV === 'test') {
      const databaseName = await this.prisma.getDatabaseName();
      if (databaseName) {
        body.databaseName = databaseName;
      }
      const databaseClusterId = await this.prisma.getDatabaseClusterId();
      if (databaseClusterId) {
        body.databaseClusterId = databaseClusterId;
      }
    }

    return body;
  }
}

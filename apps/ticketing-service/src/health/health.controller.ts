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
    summary: 'Service and ticketing_db readiness check',
    description:
      'Checks local ticketing_db connectivity only. Never depends on RabbitMQ or downstream HTTP services.',
  })
  async check(@Res({ passthrough: true }) res: Response) {
    const dbReady = await this.prisma.checkReadiness();
    const status = dbReady ? 'ok' : 'degraded';
    if (!dbReady) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
    }

    return {
      status,
      service: 'ticketing-service',
      database: dbReady ? 'up' : 'down',
      timestamp: new Date().toISOString(),
    };
  }
}

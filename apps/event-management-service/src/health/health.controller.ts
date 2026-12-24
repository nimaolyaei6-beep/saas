import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator.js';
import { PrismaService } from '../database/prisma.service.js';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Service and event_db database readiness health check' })
  @ApiOkResponse({
    description: 'Service and event_db are healthy',
    schema: {
      example: { status: 'ok', service: 'event-management-service', database: 'up' },
    },
  })
  @ApiServiceUnavailableResponse({
    description: 'Database readiness check failed',
    schema: {
      example: { status: 'degraded', service: 'event-management-service', database: 'down' },
    },
  })
  async check(@Res() res: Response): Promise<void> {
    const dbReady = await this.prisma.checkReadiness();
    const statusCode = dbReady ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE;

    res.status(statusCode).json({
      status: dbReady ? 'ok' : 'degraded',
      service: 'event-management-service',
      database: dbReady ? 'up' : 'down',
    });
  }
}

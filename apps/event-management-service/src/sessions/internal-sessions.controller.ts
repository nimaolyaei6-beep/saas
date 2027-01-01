import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { InternalServiceKeyGuard } from '../auth/guards/internal-service-key.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { INTERNAL_SERVICE_KEY_HEADER } from '../identity-client/identity-client.service.js';
import {
  InternalBatchSessionMetadataRequestDto,
  InternalTenantSessionsByDateRangeDto,
} from './dto/internal-batch-session-metadata.dto.js';
import { SessionsService } from './sessions.service.js';

@ApiTags('Internal Sessions')
@ApiHeader({
  name: INTERNAL_SERVICE_KEY_HEADER,
  required: true,
  description: 'Shared internal service key for backend-to-backend calls',
})
@Public()
@UseGuards(InternalServiceKeyGuard)
@Controller('internal/sessions')
export class InternalSessionsController {
  constructor(private readonly sessionsService: SessionsService) {}

  @Post('batch-metadata')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Batch session metadata retrieved successfully')
  @ApiOperation({
    summary: 'Batch read-only session metadata (event/venue/slot/city/salesStartAt) for Ticketing analytics',
  })
  getBatchMetadata(@Body() dto: InternalBatchSessionMetadataRequestDto) {
    return this.sessionsService.getBatchSessionMetadata(dto.sessionIds);
  }

  @Post('tenant-by-date-range')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Tenant sessions retrieved successfully')
  @ApiOperation({
    summary: 'Read-only authoritative tenant sessions within a slot date range for Ticketing analytics',
  })
  listTenantSessionsByDateRange(@Body() dto: InternalTenantSessionsByDateRangeDto) {
    return this.sessionsService.listTenantSessionsForDateRange(dto);
  }

  @Get(':sessionId/ticketing-context')
  @ResponseMessage('Session ticketing context retrieved successfully')
  @ApiOperation({
    summary: 'Read-only authoritative Event/Session context for Ticketing Service',
  })
  getTicketingContext(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.sessionsService.getTicketingContext(sessionId);
  }
}

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { CreateSessionDto, UpdateSessionDto } from './dto/session.dto.js';
import {
  SessionsService,
  type SessionResponse,
  type SessionTransitionResponse,
} from './sessions.service.js';

@ApiTags('Tenant Sessions')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId')
export class SessionsController {
  constructor(private readonly sessionsService: SessionsService) {}

  @Get('events/:eventId/sessions')
  @ResponseMessage('Event sessions retrieved successfully')
  @ApiOperation({ summary: 'List scheduled and historical sessions for a tenant event' })
  @ApiOkResponse({ description: 'Event sessions (ticketPrice serialized as decimal string)' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async listByEvent(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
  ): Promise<SessionResponse[]> {
    return this.sessionsService.listEventSessions(tenantId, eventId);
  }

  @Post('events/:eventId/sessions')
  @ResponseMessage('Session created successfully')
  @ApiOperation({ summary: 'Schedule a new session for an event using an active venue with seats and an active TimeSlot' })
  @ApiCreatedResponse({ description: 'Created session' })
  @ApiBadRequestResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async create(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
    @Body() dto: CreateSessionDto,
  ): Promise<SessionResponse> {
    return this.sessionsService.createSession(tenantId, eventId, dto);
  }

  @Get('sessions/:sessionId')
  @ResponseMessage('Session retrieved successfully')
  @ApiOperation({ summary: 'Retrieve a tenant-owned session by ID' })
  @ApiOkResponse({ description: 'Session details' })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async getOne(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ): Promise<SessionResponse> {
    return this.sessionsService.getSession(tenantId, sessionId);
  }

  @Patch('sessions/:sessionId')
  @ResponseMessage('Session updated successfully')
  @ApiOperation({
    summary:
      'Modify an eligible SCHEDULED session (permitted on DRAFT events, or on PUBLISHED events with zero sold/active-reserved seats)',
  })
  @ApiOkResponse({ description: 'Updated session' })
  @ApiBadRequestResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async update(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Body() dto: UpdateSessionDto,
  ): Promise<SessionResponse> {
    return this.sessionsService.updateSession(tenantId, sessionId, dto);
  }

  @Delete('sessions/:sessionId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Session deleted successfully')
  @ApiOperation({ summary: 'Delete a session only when its parent event is DRAFT' })
  @ApiOkResponse({ description: 'Session deleted' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async remove(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ): Promise<{ deleted: true }> {
    await this.sessionsService.deleteSession(tenantId, sessionId);
    return { deleted: true };
  }

  @Post('sessions/:sessionId/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Session cancelled successfully')
  @ApiOperation({ summary: 'Cancel a SCHEDULED session (reconciles parent PUBLISHED event state if last session)' })
  @ApiOkResponse({ description: 'Updated session and resulting parent event status' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async cancel(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ): Promise<SessionTransitionResponse> {
    return this.sessionsService.cancelSession(tenantId, sessionId);
  }

  @Post('sessions/:sessionId/complete')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Session marked completed successfully')
  @ApiOperation({ summary: 'Complete a SCHEDULED session (reconciles parent PUBLISHED event state if last session)' })
  @ApiOkResponse({ description: 'Updated session and resulting parent event status' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async complete(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ): Promise<SessionTransitionResponse> {
    return this.sessionsService.completeSession(tenantId, sessionId);
  }
}

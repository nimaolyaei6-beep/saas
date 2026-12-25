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
import { CurrentTenantContext } from '../auth/decorators/tenant-context.decorator.js';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import type { VerifiedTenantContext } from '../auth/jwt.types.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { CreateEventDto, UpdateEventDto } from './dto/event.dto.js';
import { EventsService, type EventResponse } from './events.service.js';

@ApiTags('Tenant Events')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId/events')
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Get()
  @ResponseMessage('Tenant events retrieved successfully')
  @ApiOperation({
    summary:
      'List events owned by the tenant (returns aggregate status only; use GET /tenants/:tenantId/events/:eventId/sessions for individual Session statuses)',
  })
  @ApiOkResponse({ description: 'Tenant events with aggregate status and derived session date range' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async list(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
  ): Promise<EventResponse[]> {
    return this.eventsService.listTenantEvents(tenantId);
  }

  @Post()
  @ResponseMessage('Draft event created successfully')
  @ApiOperation({ summary: 'Create a new DRAFT event (does not consume active-event quota)' })
  @ApiCreatedResponse({ description: 'Created DRAFT event' })
  @ApiBadRequestResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async create(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Body() dto: CreateEventDto,
  ): Promise<EventResponse> {
    return this.eventsService.createEvent(tenantId, dto);
  }

  @Get(':eventId')
  @ResponseMessage('Event retrieved successfully')
  @ApiOperation({
    summary:
      'Retrieve a tenant-owned event by ID (returns aggregate status only; call GET /tenants/:tenantId/events/:eventId/sessions for individual Session statuses)',
  })
  @ApiOkResponse({ description: 'Event details with aggregate status and derived session date range' })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async getOne(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
  ): Promise<EventResponse> {
    return this.eventsService.getEvent(tenantId, eventId);
  }

  @Patch(':eventId')
  @ResponseMessage('Event updated successfully')
  @ApiOperation({ summary: 'Edit a DRAFT event' })
  @ApiOkResponse({ description: 'Updated event' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async update(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
    @Body() dto: UpdateEventDto,
  ): Promise<EventResponse> {
    return this.eventsService.updateEvent(tenantId, eventId, dto);
  }

  @Delete(':eventId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Draft event deleted successfully')
  @ApiOperation({ summary: 'Delete a DRAFT event that has no sessions' })
  @ApiOkResponse({ description: 'Event deleted' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async remove(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
  ): Promise<{ deleted: true }> {
    await this.eventsService.deleteEvent(tenantId, eventId);
    return { deleted: true };
  }

  @Post(':eventId/publish')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Event published successfully')
  @ApiOperation({ summary: 'Publish a DRAFT event (enforces active subscription, scheduled session, and dynamic maxActiveEvents quota)' })
  @ApiOkResponse({ description: 'Published event' })
  @ApiBadRequestResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async publish(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
    @CurrentTenantContext() tenantContext: VerifiedTenantContext,
  ): Promise<EventResponse> {
    return this.eventsService.publishEvent(tenantId, eventId, tenantContext);
  }

  @Post(':eventId/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Event cancelled successfully')
  @ApiOperation({
    summary:
      'Cancel remaining SCHEDULED sessions of a DRAFT or PUBLISHED event, preserving COMPLETED/CANCELLED sessions and recalculating aggregate Event status',
  })
  @ApiOkResponse({ description: 'Updated event with reconciled aggregate status' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async cancel(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
  ): Promise<EventResponse> {
    return this.eventsService.cancelEvent(tenantId, eventId);
  }

  @Post(':eventId/complete')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Event marked completed successfully')
  @ApiOperation({ summary: 'Complete a PUBLISHED event once all sessions are terminal and at least one is COMPLETED' })
  @ApiOkResponse({ description: 'Completed event' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async complete(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
  ): Promise<EventResponse> {
    return this.eventsService.completeEvent(tenantId, eventId);
  }
}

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
import { RequireSystemRoles } from '../auth/decorators/system-roles.decorator.js';
import { SystemRolesGuard } from '../auth/guards/system-roles.guard.js';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { CreateTimeSlotDto, UpdateTimeSlotDto } from './dto/time-slot.dto.js';
import { TimeSlotsService, type TimeSlotResponse } from './time-slots.service.js';

@ApiTags('Tenant TimeSlots (Read-Only)')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId/time-slots')
export class TenantTimeSlotsController {
  constructor(private readonly timeSlotsService: TimeSlotsService) {}

  @Get()
  @ResponseMessage('Active time slots retrieved successfully')
  @ApiOperation({ summary: 'List active predefined system time slots selectable for sessions' })
  @ApiOkResponse({ description: 'Active time slots' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async listActive(): Promise<TimeSlotResponse[]> {
    return this.timeSlotsService.listActiveTimeSlots();
  }
}

@ApiTags('Admin TimeSlots')
@ApiBearerAuth()
@UseGuards(SystemRolesGuard)
@RequireSystemRoles('PLATFORM_ADMIN')
@Controller('admin/time-slots')
export class AdminTimeSlotsController {
  constructor(private readonly timeSlotsService: TimeSlotsService) {}

  @Get()
  @ResponseMessage('All time slots retrieved successfully')
  @ApiOperation({ summary: 'List all predefined system time slots — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'All time slots' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async listAll(): Promise<TimeSlotResponse[]> {
    return this.timeSlotsService.listAllTimeSlots();
  }

  @Post()
  @ResponseMessage('Time slot created successfully')
  @ApiOperation({ summary: 'Create a non-overlapping predefined time slot — PLATFORM_ADMIN only' })
  @ApiCreatedResponse({ description: 'Created time slot' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async create(@Body() dto: CreateTimeSlotDto): Promise<TimeSlotResponse> {
    return this.timeSlotsService.createTimeSlot(dto);
  }

  @Patch(':timeSlotId')
  @ResponseMessage('Time slot updated successfully')
  @ApiOperation({ summary: 'Update a time slot (times cannot be changed if referenced by sessions) — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'Updated time slot' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async update(
    @Param('timeSlotId', new ParseUUIDPipe({ version: '4' })) timeSlotId: string,
    @Body() dto: UpdateTimeSlotDto,
  ): Promise<TimeSlotResponse> {
    return this.timeSlotsService.updateTimeSlot(timeSlotId, dto);
  }

  @Post(':timeSlotId/deactivate')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Time slot deactivated successfully')
  @ApiOperation({ summary: 'Deactivate a time slot so it cannot be selected for new sessions — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'Deactivated time slot' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async deactivate(
    @Param('timeSlotId', new ParseUUIDPipe({ version: '4' })) timeSlotId: string,
  ): Promise<TimeSlotResponse> {
    return this.timeSlotsService.deactivateTimeSlot(timeSlotId);
  }

  @Delete(':timeSlotId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Time slot deleted successfully')
  @ApiOperation({ summary: 'Delete an unreferenced time slot — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'Time slot deleted' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async remove(
    @Param('timeSlotId', new ParseUUIDPipe({ version: '4' })) timeSlotId: string,
  ): Promise<{ deleted: true }> {
    await this.timeSlotsService.deleteTimeSlot(timeSlotId);
    return { deleted: true };
  }
}

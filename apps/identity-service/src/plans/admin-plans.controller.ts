import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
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
import { RequireSystemRoles } from '../auth/decorators/roles.decorator.js';
import { SystemRolesGuard } from '../auth/guards/system-roles.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { SystemRole } from '../../generated/prisma/client.js';
import { CreatePlanDto } from './dto/create-plan.dto.js';
import { PaginatedPlansResponseDto, PlanResponseDto } from './dto/plan-response.dto.js';
import { UpdatePlanDto } from './dto/update-plan.dto.js';
import { PlansService } from './plans.service.js';

@ApiTags('Admin - Plans')
@ApiBearerAuth()
@UseGuards(SystemRolesGuard)
@RequireSystemRoles(SystemRole.PLATFORM_ADMIN)
@Controller('admin/plans')
export class AdminPlansController {
  constructor(private readonly plansService: PlansService) {}

  @Get()
  @ResponseMessage('Plans retrieved successfully')
  @ApiOperation({ summary: 'List all plans including INACTIVE (PLATFORM_ADMIN only)' })
  @ApiOkResponse({ type: PaginatedPlansResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async listAll(@Query() query: PaginationQueryDto): Promise<PaginatedPlansResponseDto> {
    return this.plansService.listAllPlansPaginated(query);
  }

  @Post()
  @ResponseMessage('Plan created successfully')
  @ApiOperation({ summary: 'Create a new subscription plan (PLATFORM_ADMIN only)' })
  @ApiCreatedResponse({ type: PlanResponseDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async create(@Body() dto: CreatePlanDto): Promise<PlanResponseDto> {
    return this.plansService.createPlan(dto);
  }

  @Patch(':planId')
  @ResponseMessage('Plan updated successfully')
  @ApiOperation({
    summary: 'Update or deactivate a subscription plan (PLATFORM_ADMIN only)',
  })
  @ApiOkResponse({ type: PlanResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async update(
    @Param('planId', new ParseUUIDPipe({ version: '4' })) planId: string,
    @Body() dto: UpdatePlanDto,
  ): Promise<PlanResponseDto> {
    return this.plansService.updatePlan(planId, dto);
  }
}

import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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
import { SystemRole } from '../../generated/prisma/client.js';
import { ListTenantsQueryDto } from './dto/list-tenants-query.dto.js';
import { PaginatedTenantsResponseDto, TenantResponseDto } from './dto/tenant-response.dto.js';
import { UpdateTenantStatusDto } from './dto/update-tenant-status.dto.js';
import { TenantsService } from './tenants.service.js';

@ApiTags('Admin - Tenants')
@ApiBearerAuth()
@UseGuards(SystemRolesGuard)
@RequireSystemRoles(SystemRole.PLATFORM_ADMIN)
@Controller('admin/tenants')
export class AdminTenantsController {
  constructor(private readonly tenantsService: TenantsService) {}

  @Get()
  @ResponseMessage('Tenants retrieved successfully')
  @ApiOperation({
    summary: 'List all tenants including SUSPENDED ones (PLATFORM_ADMIN only)',
  })
  @ApiOkResponse({ type: PaginatedTenantsResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async listAll(@Query() query: ListTenantsQueryDto): Promise<PaginatedTenantsResponseDto> {
    return this.tenantsService.listAllTenantsAdmin(query);
  }

  @Patch(':tenantId/status')
  @ResponseMessage('Tenant status updated successfully')
  @ApiOperation({ summary: 'Activate or suspend a tenant (PLATFORM_ADMIN only)' })
  @ApiOkResponse({ type: TenantResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async updateStatus(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Body() dto: UpdateTenantStatusDto,
  ): Promise<TenantResponseDto> {
    return this.tenantsService.updateTenantStatus(tenantId, dto.status);
  }
}

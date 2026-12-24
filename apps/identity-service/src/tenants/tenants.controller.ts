import {
  Body,
  Controller,
  Get,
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
import { CurrentTenantContext, CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequireTenantRoles } from '../auth/decorators/tenant-roles.decorator.js';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import type { AuthenticatedUser, VerifiedTenantContext } from '../auth/jwt.types.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { TenantMemberRole } from '../../generated/prisma/client.js';
import { CreateTenantDto } from './dto/create-tenant.dto.js';
import { MyTenantItemDto, TenantResponseDto } from './dto/tenant-response.dto.js';
import { UpdateTenantDto } from './dto/update-tenant.dto.js';
import { TenantsService } from './tenants.service.js';

@ApiTags('Tenants')
@ApiBearerAuth()
@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenantsService: TenantsService) {}

  @Post()
  @ResponseMessage('Tenant created successfully')
  @ApiOperation({
    summary: 'Create a new tenant with OWNER membership and initial ACTIVE subscription atomically',
  })
  @ApiCreatedResponse({ type: TenantResponseDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateTenantDto,
  ): Promise<TenantResponseDto> {
    return this.tenantsService.createTenant(user.id, dto);
  }

  @Get('mine')
  @ResponseMessage('User tenants retrieved successfully')
  @ApiOperation({
    summary: 'List all ACTIVE organizations the authenticated user belongs to with roles',
  })
  @ApiOkResponse({ type: [MyTenantItemDto] })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  async listMine(@CurrentUser() user: AuthenticatedUser): Promise<MyTenantItemDto[]> {
    return this.tenantsService.listMyActiveTenants(user.id);
  }

  @Get(':tenantId')
  @UseGuards(TenantAccessGuard)
  @RequireTenantRoles(TenantMemberRole.OWNER, TenantMemberRole.MANAGER)
  @ResponseMessage('Tenant details retrieved successfully')
  @ApiOperation({ summary: 'Get tenant details (OWNER or MANAGER of ACTIVE tenant only)' })
  @ApiOkResponse({ type: TenantResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  getOne(
    @CurrentTenantContext() context: VerifiedTenantContext,
  ): TenantResponseDto {
    return context.tenant;
  }

  @Patch(':tenantId')
  @UseGuards(TenantAccessGuard)
  @RequireTenantRoles(TenantMemberRole.OWNER)
  @ResponseMessage('Tenant updated successfully')
  @ApiOperation({ summary: 'Update basic tenant information (OWNER of ACTIVE tenant only)' })
  @ApiOkResponse({ type: TenantResponseDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async update(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Body() dto: UpdateTenantDto,
  ): Promise<TenantResponseDto> {
    return this.tenantsService.updateTenant(tenantId, dto);
  }
}

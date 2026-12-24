import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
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
import { RequireTenantRoles } from '../auth/decorators/tenant-roles.decorator.js';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { TenantMemberRole } from '../../generated/prisma/client.js';
import { AddManagerDto } from './dto/add-manager.dto.js';
import { TenantMemberResponseDto } from './dto/member-response.dto.js';
import { TenantMembersService } from './tenant-members.service.js';

@ApiTags('Tenant Members')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId')
export class TenantMembersController {
  constructor(private readonly tenantMembersService: TenantMembersService) {}

  @Get('members')
  @RequireTenantRoles(TenantMemberRole.OWNER, TenantMemberRole.MANAGER)
  @ResponseMessage('Tenant members retrieved successfully')
  @ApiOperation({ summary: 'List tenant members (OWNER or MANAGER of ACTIVE tenant)' })
  @ApiOkResponse({ type: [TenantMemberResponseDto] })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async listMembers(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
  ): Promise<TenantMemberResponseDto[]> {
    return this.tenantMembersService.listMembers(tenantId);
  }

  @Post('manager')
  @RequireTenantRoles(TenantMemberRole.OWNER)
  @ResponseMessage('Tenant manager added successfully')
  @ApiOperation({ summary: 'Add a MANAGER to the tenant (OWNER of ACTIVE tenant only)' })
  @ApiCreatedResponse({ type: TenantMemberResponseDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async addManager(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Body() dto: AddManagerDto,
  ): Promise<TenantMemberResponseDto> {
    return this.tenantMembersService.addManager(tenantId, dto.userId);
  }

  @Delete('manager/:userId')
  @RequireTenantRoles(TenantMemberRole.OWNER)
  @ResponseMessage('Tenant manager removed successfully')
  @ApiOperation({
    summary: 'Remove the MANAGER from the tenant (OWNER of ACTIVE tenant only; OWNER cannot be removed)',
  })
  @ApiOkResponse({ description: 'Manager removed successfully' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async removeManager(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
  ): Promise<{ removed: true; userId: string }> {
    return this.tenantMembersService.removeManager(tenantId, userId);
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequireSystemRoles } from '../auth/decorators/roles.decorator.js';
import { SystemRolesGuard } from '../auth/guards/system-roles.guard.js';
import type { AuthenticatedUser } from '../auth/jwt.types.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { SystemRole } from '../../generated/prisma/client.js';
import { PaginatedAdminUsersResponseDto } from './dto/admin-user-list-response.dto.js';
import { ListUsersQueryDto } from './dto/list-users-query.dto.js';
import { UpdateUserStatusDto } from './dto/update-user-status.dto.js';
import { UserResponseDto } from './dto/user-response.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('Admin - Users')
@ApiBearerAuth()
@UseGuards(SystemRolesGuard)
@RequireSystemRoles(SystemRole.PLATFORM_ADMIN)
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @ResponseMessage('Users retrieved successfully')
  @ApiOperation({ summary: 'List users (minimized fields, PLATFORM_ADMIN only)' })
  @ApiOkResponse({ type: PaginatedAdminUsersResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async listUsers(@Query() query: ListUsersQueryDto): Promise<PaginatedAdminUsersResponseDto> {
    return this.usersService.listUsersAdmin(query);
  }

  @Patch(':userId/status')
  @ResponseMessage('User status updated successfully')
  @ApiOperation({ summary: 'Activate or suspend a user account (PLATFORM_ADMIN only)' })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async updateStatus(
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
    @Body() dto: UpdateUserStatusDto,
    @CurrentUser() admin: AuthenticatedUser,
  ): Promise<UserResponseDto> {
    return this.usersService.updateUserStatus(userId, dto.status, admin.id);
  }
}

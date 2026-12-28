import {
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import type { AuthenticatedUser } from '../auth/jwt.types.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { WaitlistService } from './waitlist.service.js';

@ApiTags('Waitlist (Customer)')
@ApiBearerAuth()
@Controller('sessions/:sessionId/waitlist')
export class WaitlistController {
  constructor(private readonly waitlistService: WaitlistService) {}

  @Post()
  @ResponseMessage('Registered on session waitlist successfully')
  @ApiOperation({
    summary:
      'Register authenticated customer interest in a genuinely sold-out session (does not allocate seats)',
  })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  joinWaitlist(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.waitlistService.joinWaitlist(sessionId, user.id);
  }

  @Delete()
  @ResponseMessage('Removed from session waitlist successfully')
  @ApiOperation({
    summary: 'Cancel authenticated customer waitlist interest for a session',
  })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  leaveWaitlist(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.waitlistService.leaveWaitlist(sessionId, user.id);
  }
}

@ApiTags('Waitlist (Organizer)')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId/sessions/:sessionId/waitlist')
export class TenantWaitlistController {
  constructor(private readonly waitlistService: WaitlistService) {}

  @Get()
  @ResponseMessage('Session waitlist retrieved successfully')
  @ApiOperation({
    summary: 'Get active waitlist count and interested customer list (OWNER/MANAGER only)',
  })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  listWaitlist(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.waitlistService.listTenantSessionWaitlist(tenantId, sessionId, query);
  }
}

import {
  Body,
  Controller,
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
import { CreateSubscriptionDto } from './dto/create-subscription.dto.js';
import {
  SubscriptionResponseDto,
  TenantSubscriptionOverviewDto,
} from './dto/subscription-response.dto.js';
import { SubscriptionsService } from './subscriptions.service.js';

@ApiTags('Subscriptions')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId')
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Get('subscription')
  @RequireTenantRoles(TenantMemberRole.OWNER, TenantMemberRole.MANAGER)
  @ResponseMessage('Tenant subscription retrieved successfully')
  @ApiOperation({
    summary: 'Get current valid subscription and full history (OWNER or MANAGER of ACTIVE tenant)',
  })
  @ApiOkResponse({ type: TenantSubscriptionOverviewDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async getSubscription(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
  ): Promise<TenantSubscriptionOverviewDto> {
    return this.subscriptionsService.getTenantSubscriptionOverview(tenantId);
  }

  @Post('subscriptions')
  @RequireTenantRoles(TenantMemberRole.OWNER)
  @ResponseMessage('Subscription created successfully')
  @ApiOperation({
    summary: 'Create a new subscription or renew an expired one (OWNER of ACTIVE tenant only)',
  })
  @ApiCreatedResponse({ type: SubscriptionResponseDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async createSubscription(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Body() dto: CreateSubscriptionDto,
  ): Promise<SubscriptionResponseDto> {
    return this.subscriptionsService.createOrRenewSubscription(tenantId, dto);
  }
}

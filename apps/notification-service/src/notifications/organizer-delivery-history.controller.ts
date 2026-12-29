import {
  Controller,
  Get,
  HttpStatus,
  Param,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import { TenantContext } from '../auth/decorators/tenant-context.decorator.js';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import type { VerifiedTenantContext } from '../auth/jwt.types.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { NotificationsService } from './notifications.service.js';

@ApiTags('Organizer Campaign Delivery History')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId/campaigns/:campaignId/recipients/:recipientUserId')
export class OrganizerDeliveryHistoryController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get('delivery-attempts')
  @ResponseMessage('Campaign recipient delivery history retrieved successfully')
  @ApiParam({ name: 'tenantId', description: 'Tenant UUID' })
  @ApiParam({ name: 'campaignId', description: 'Campaign UUID' })
  @ApiParam({ name: 'recipientUserId', description: 'Recipient user UUID' })
  @ApiOperation({
    summary: 'Retrieve delivery attempts for a campaign recipient',
    description:
      'Requires OWNER or MANAGER role in the active tenant. Derives the deterministic UUIDv5 campaign notification ID and returns its final status and chronological delivery attempts.',
  })
  getDeliveryAttempts(
    @TenantContext() tenantContext: VerifiedTenantContext,
    @Param('campaignId') campaignId: string,
    @Param('recipientUserId') recipientUserId: string,
  ) {
    if (!isUUID(campaignId)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'A valid campaignId UUID path parameter is required',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!isUUID(recipientUserId)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'A valid recipientUserId UUID path parameter is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    return this.notificationsService.getCampaignRecipientDeliveryHistory(
      tenantContext.tenantId,
      campaignId,
      recipientUserId,
    );
  }
}

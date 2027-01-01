import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { TenantContext } from '../auth/decorators/tenant-context.decorator.js';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import type { VerifiedTenantContext } from '../auth/jwt.types.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { CampaignsService } from './campaigns.service.js';
import { CreateCampaignDto } from './dto/campaign.dto.js';

@ApiTags('Campaigns')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId/campaigns')
export class CampaignsController {
  constructor(private readonly campaignsService: CampaignsService) {}

  @Get()
  @ResponseMessage('Campaigns retrieved successfully')
  @ApiOperation({ summary: 'List tenant campaigns (paginated)' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  listCampaigns(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.campaignsService.listCampaigns(tenantId, query);
  }

  @Post()
  @ResponseMessage('Campaign created and queued for asynchronous delivery')
  @ApiOperation({
    summary:
      'Start a campaign for a tenant segment (enforces active subscription, maxCampaignsPerMonth in Asia/Tehran, and non-empty recipient snapshot)',
  })
  @ApiCreatedResponse({ description: 'Started campaign in PROCESSING status' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiUnprocessableEntityResponse({ type: ApiErrorEnvelopeDto })
  createCampaign(
    @TenantContext() tenantContext: VerifiedTenantContext,
    @Body() dto: CreateCampaignDto,
  ) {
    return this.campaignsService.createCampaign(tenantContext, dto);
  }

  @Get(':campaignId')
  @ResponseMessage('Campaign retrieved successfully')
  @ApiOperation({ summary: 'Get campaign details and aggregate delivery status' })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  getCampaign(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('campaignId', new ParseUUIDPipe({ version: '4' })) campaignId: string,
  ) {
    return this.campaignsService.getCampaign(tenantId, campaignId);
  }

  @Get(':campaignId/recipients')
  @ResponseMessage('Campaign recipients retrieved successfully')
  @ApiOperation({ summary: 'List paginated campaign recipients and delivery/outbox state' })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  listCampaignRecipients(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('campaignId', new ParseUUIDPipe({ version: '4' })) campaignId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.campaignsService.listCampaignRecipients(tenantId, campaignId, query);
  }
}

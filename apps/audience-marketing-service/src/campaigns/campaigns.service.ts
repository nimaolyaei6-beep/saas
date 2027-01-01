import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  CampaignRecipientStatus,
  CampaignStatus,
  type CampaignChannel,
} from '../../generated/prisma/client.js';
import type { VerifiedTenantContext } from '../auth/jwt.types.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  buildPaginationMeta,
  type PaginationMetaDto,
  type PaginationQueryDto,
} from '../common/dto/pagination-query.dto.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import {
  acquireCampaignQuotaLock,
  acquireCampaignStatusLock,
} from '../common/utils/locks.util.js';
import { getTehranMonthBounds } from '../common/utils/money.util.js';
import { PrismaService } from '../database/prisma.service.js';
import { IdentityClientService } from '../identity-client/identity-client.service.js';
import { CampaignOutboxPublisherService } from '../rabbitmq/campaign-outbox-publisher.service.js';
import { parseSegmentRules } from '../segments/segment-rules.js';
import { SegmentsService } from '../segments/segments.service.js';
import type { CreateCampaignDto } from './dto/campaign.dto.js';

export type FinalDeliveryResultStatus = 'SUCCESS' | 'FAILED';

export interface ApplyDeliveryResultInput {
  tenantId: string;
  resultMessageId: string;
  campaignId: string;
  recipientUserId: string;
  status: FinalDeliveryResultStatus;
  attemptedAt: string;
}

export type ApplyDeliveryResultOutcome =
  | {
      kind: 'APPLIED';
      campaignStatus: CampaignStatus;
      completedAt: Date | null;
    }
  | { kind: 'DUPLICATE_MESSAGE' }
  | { kind: 'ALREADY_FINALIZED' }
  | { kind: 'REJECTED'; reason: string };

export function computeCampaignAggregateStatus(
  statuses: readonly CampaignRecipientStatus[],
): CampaignStatus {
  if (statuses.length === 0 || statuses.some((s) => s === CampaignRecipientStatus.PENDING)) {
    return CampaignStatus.PROCESSING;
  }
  if (statuses.some((s) => s === CampaignRecipientStatus.FAILED)) {
    return CampaignStatus.COMPLETED_WITH_ERRORS;
  }
  return CampaignStatus.COMPLETED;
}

export interface CampaignResponse {
  id: string;
  tenantId: string;
  segmentId: string;
  segmentName?: string | null;
  title: string;
  message: string;
  channel: CampaignChannel;
  status: CampaignStatus;
  createdAt: Date;
  startedAt: Date;
  completedAt: Date | null;
  recipientCount?: number;
}

export interface CampaignRecipientResponse {
  campaignId: string;
  userId: string;
  fullName?: string | null;
  status: CampaignRecipientStatus;
  createdAt: Date;
  requestMessageId: string;
  requestPublishedAt: Date | null;
  requestPublishAttempts: number;
  requestNextPublishAt: Date | null;
  requestLastPublishError: string | null;
  resultMessageId: string | null;
  resultReceivedAt: Date | null;
}

function mapCampaign(
  campaign: {
    id: string;
    tenantId: string;
    segmentId: string;
    segment?: { name: string } | null;
    title: string;
    message: string;
    channel: CampaignChannel;
    status: CampaignStatus;
    createdAt: Date;
    startedAt: Date;
    completedAt: Date | null;
    _count?: { recipients: number };
  },
): CampaignResponse {
  return {
    id: campaign.id,
    tenantId: campaign.tenantId,
    segmentId: campaign.segmentId,
    segmentName: campaign.segment?.name ?? null,
    title: campaign.title,
    message: campaign.message,
    channel: campaign.channel,
    status: campaign.status,
    createdAt: campaign.createdAt,
    startedAt: campaign.startedAt,
    completedAt: campaign.completedAt,
    ...(campaign._count !== undefined ? { recipientCount: campaign._count.recipients } : {}),
  };
}

function mapRecipient(row: {
  campaignId: string;
  userId: string;
  status: CampaignRecipientStatus;
  createdAt: Date;
  requestMessageId: string;
  requestPublishedAt: Date | null;
  requestPublishAttempts: number;
  requestNextPublishAt: Date | null;
  requestLastPublishError: string | null;
  resultMessageId: string | null;
  resultReceivedAt: Date | null;
}): CampaignRecipientResponse {
  return {
    campaignId: row.campaignId,
    userId: row.userId,
    status: row.status,
    createdAt: row.createdAt,
    requestMessageId: row.requestMessageId,
    requestPublishedAt: row.requestPublishedAt,
    requestPublishAttempts: row.requestPublishAttempts,
    requestNextPublishAt: row.requestNextPublishAt,
    requestLastPublishError: row.requestLastPublishError,
    resultMessageId: row.resultMessageId,
    resultReceivedAt: row.resultReceivedAt,
  };
}

@Injectable()
export class CampaignsService {
  private readonly logger = new Logger(CampaignsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly segmentsService: SegmentsService,
    private readonly outboxPublisher: CampaignOutboxPublisherService,
    private readonly identityClient: IdentityClientService,
  ) {}

  /**
   * Starts a campaign atomically:
   * 1. Requires ACTIVE subscription and valid non-negative maxCampaignsPerMonth (0 = zero allowed).
   * 2. Acquires a transaction-scoped advisory lock per (tenantId, Asia/Tehran YYYY-MM).
   * 3. Validates the Segment belongs to tenantId.
   * 4. Evaluates eligible customer IDs and rejects if empty WITHOUT consuming quota.
   * 5. Counts campaigns started in the current UTC month and enforces maxCampaignsPerMonth.
   * 6. Creates Campaign + all CampaignRecipients (with stable request_message_id) atomically.
   * 7. Nudges the outbox publisher ONLY after the transaction commits.
   */
  async createCampaign(
    tenantContext: VerifiedTenantContext,
    dto: CreateCampaignDto,
    now = new Date(),
  ): Promise<CampaignResponse> {
    if (tenantContext.subscriptionStatus !== 'ACTIVE') {
      throw new AppException(
        ERROR_CODES.SUBSCRIPTION_INACTIVE,
        'An active subscription is required to start campaigns',
        HttpStatus.FORBIDDEN,
      );
    }

    const maxCampaignsPerMonth = tenantContext.maxCampaignsPerMonth;
    if (
      typeof maxCampaignsPerMonth !== 'number' ||
      !Number.isInteger(maxCampaignsPerMonth) ||
      maxCampaignsPerMonth < 0
    ) {
      throw new AppException(
        ERROR_CODES.SUBSCRIPTION_INACTIVE,
        'Tenant subscription plan does not define a valid monthly campaign limit',
        HttpStatus.FORBIDDEN,
      );
    }

    const trimmedTitle = dto.title.trim();
    const trimmedMessage = dto.message.trim();
    if (trimmedTitle.length === 0 || trimmedMessage.length === 0) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'Campaign title and message must not be empty or whitespace-only',
        HttpStatus.BAD_REQUEST,
      );
    }

    const tenantId = tenantContext.tenantId;
    const { monthStart, nextMonthStart, monthKey } = getTehranMonthBounds(now);

    const created = await this.prisma.$transaction(async (tx) => {
      await acquireCampaignQuotaLock(tx, tenantId, monthKey);

      const segment = await tx.segment.findFirst({
        where: { id: dto.segmentId, tenantId },
        select: { id: true, name: true, rulesJson: true },
      });

      if (!segment) {
        throw new AppException(
          ERROR_CODES.SEGMENT_NOT_FOUND,
          'Segment was not found in this tenant',
          HttpStatus.NOT_FOUND,
        );
      }

      const parsedRules = parseSegmentRules(segment.rulesJson);
      if (!parsedRules.success) {
        throw new AppException(
          ERROR_CODES.INVALID_SEGMENT_RULES,
          'Stored segment rules are invalid',
          HttpStatus.CONFLICT,
          parsedRules.issues,
        );
      }

      const hasEligible = await this.segmentsService.hasEligibleProfilesTx(
        tx,
        tenantId,
        parsedRules.data,
      );

      if (!hasEligible) {
        throw new AppException(
          ERROR_CODES.CAMPAIGN_NO_RECIPIENTS,
          'No eligible customers match this segment; campaign was not started and no quota was consumed',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }

      const startedThisMonth = await tx.campaign.count({
        where: {
          tenantId,
          startedAt: {
            gte: monthStart,
            lt: nextMonthStart,
          },
        },
      });

      if (startedThisMonth >= maxCampaignsPerMonth) {
        throw new AppException(
          ERROR_CODES.CAMPAIGN_QUOTA_EXCEEDED,
          `Tenant has reached the monthly campaign limit (${maxCampaignsPerMonth}) for Asia/Tehran month ${monthKey}`,
          HttpStatus.FORBIDDEN,
        );
      }

      const campaignId = randomUUID();
      const campaign = await tx.campaign.create({
        data: {
          id: campaignId,
          tenantId,
          segmentId: segment.id,
          title: trimmedTitle,
          message: trimmedMessage,
          channel: dto.channel,
          status: CampaignStatus.PROCESSING,
          startedAt: now,
          completedAt: null,
        },
      });

      const recipientCount =
        await this.segmentsService.snapshotCampaignRecipientsTx(
          tx,
          campaign.id,
          tenantId,
          parsedRules.data,
          now,
        );

      if (recipientCount === 0) {
        throw new AppException(
          ERROR_CODES.CAMPAIGN_NO_RECIPIENTS,
          'No eligible customers match this segment; campaign was not started and no quota was consumed',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }

      return {
        ...mapCampaign({ ...campaign, segment: { name: segment.name } }),
        recipientCount,
      };
    });

    // Post-commit best-effort outbox nudge (never blocks or rolls back campaign creation).
    this.outboxPublisher.publishPendingBatch().catch((error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Post-commit campaign outbox nudge failed (will retry on interval): ${redactSensitiveText(msg)}`,
      );
    });

    return created;
  }

  async listCampaigns(
    tenantId: string,
    query: PaginationQueryDto,
  ): Promise<{ items: CampaignResponse[]; meta: PaginationMetaDto }> {
    const skip = (query.page - 1) * query.limit;
    const [campaigns, total] = await this.prisma.$transaction([
      this.prisma.campaign.findMany({
        where: { tenantId },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: query.limit,
        include: {
          segment: { select: { name: true } },
          _count: {
            select: { recipients: true },
          },
        },
      }),
      this.prisma.campaign.count({ where: { tenantId } }),
    ]);

    return {
      items: campaigns.map(mapCampaign),
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async getCampaign(
    tenantId: string,
    campaignId: string,
  ): Promise<CampaignResponse> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, tenantId },
      include: {
        segment: { select: { name: true } },
        _count: {
          select: { recipients: true },
        },
      },
    });

    if (!campaign) {
      throw new AppException(
        ERROR_CODES.CAMPAIGN_NOT_FOUND,
        'Campaign was not found in this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    return mapCampaign(campaign);
  }

  async listCampaignRecipients(
    tenantId: string,
    campaignId: string,
    query: PaginationQueryDto,
  ): Promise<{ items: CampaignRecipientResponse[]; meta: PaginationMetaDto }> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, tenantId },
      select: { id: true },
    });

    if (!campaign) {
      throw new AppException(
        ERROR_CODES.CAMPAIGN_NOT_FOUND,
        'Campaign was not found in this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    const skip = (query.page - 1) * query.limit;
    const [recipients, total] = await this.prisma.$transaction([
      this.prisma.campaignRecipient.findMany({
        where: { campaignId },
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.campaignRecipient.count({ where: { campaignId } }),
    ]);

    const nameMap = await this.identityClient.batchLookupUsers(
      recipients.map((r) => r.userId),
    );

    return {
      items: recipients.map((row) => ({
        ...mapRecipient(row),
        fullName: nameMap.get(row.userId) ?? null,
      })),
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  /**
   * Atomically applies a final CampaignDeliveryResult (SUCCESS | FAILED).
   * - Validates tenant ownership of the campaign.
   * - Deduplicates repeated resultMessageId deliveries.
   * - Never overwrites an already-finalized recipient result with a stale/conflicting message.
   * - Serializes status aggregation with a campaign-scoped advisory lock.
   */
  async applyDeliveryResult(
    input: ApplyDeliveryResultInput,
  ): Promise<ApplyDeliveryResultOutcome> {
    const receivedAt = new Date();

    return this.prisma.$transaction(async (tx) => {
      await acquireCampaignStatusLock(tx, input.campaignId);

      const campaign = await tx.campaign.findUnique({
        where: { id: input.campaignId },
        select: { id: true, tenantId: true, status: true },
      });

      if (!campaign) {
        return { kind: 'REJECTED', reason: 'Campaign not found' };
      }

      if (campaign.tenantId !== input.tenantId) {
        return { kind: 'REJECTED', reason: 'Tenant mismatch for campaign' };
      }

      const existingMessageRecipient = await tx.campaignRecipient.findUnique({
        where: { resultMessageId: input.resultMessageId },
        select: { campaignId: true, userId: true },
      });

      if (existingMessageRecipient) {
        if (
          existingMessageRecipient.campaignId === input.campaignId &&
          existingMessageRecipient.userId === input.recipientUserId
        ) {
          return { kind: 'DUPLICATE_MESSAGE' };
        }
        return {
          kind: 'REJECTED',
          reason: 'resultMessageId is already associated with a different recipient',
        };
      }

      const recipient = await tx.campaignRecipient.findUnique({
        where: {
          campaignId_userId: {
            campaignId: input.campaignId,
            userId: input.recipientUserId,
          },
        },
        select: { status: true, resultMessageId: true },
      });

      if (!recipient) {
        return { kind: 'REJECTED', reason: 'Campaign recipient not found' };
      }

      if (recipient.status !== CampaignRecipientStatus.PENDING) {
        return { kind: 'ALREADY_FINALIZED' };
      }

      const nextRecipientStatus =
        input.status === 'SUCCESS'
          ? CampaignRecipientStatus.SUCCESS
          : CampaignRecipientStatus.FAILED;

      await tx.campaignRecipient.update({
        where: {
          campaignId_userId: {
            campaignId: input.campaignId,
            userId: input.recipientUserId,
          },
        },
        data: {
          status: nextRecipientStatus,
          resultMessageId: input.resultMessageId,
          resultReceivedAt: receivedAt,
        },
      });

      const allRecipients = await tx.campaignRecipient.findMany({
        where: { campaignId: input.campaignId },
        select: { status: true },
      });

      const nextCampaignStatus = computeCampaignAggregateStatus(
        allRecipients.map((r) => r.status),
      );
      const completedAt =
        nextCampaignStatus === CampaignStatus.PROCESSING ? null : receivedAt;

      if (nextCampaignStatus !== campaign.status) {
        await tx.campaign.update({
          where: { id: input.campaignId },
          data: {
            status: nextCampaignStatus,
            completedAt,
          },
        });
      }

      return {
        kind: 'APPLIED',
        campaignStatus: nextCampaignStatus,
        completedAt,
      };
    });
  }
}

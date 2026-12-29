import { HttpStatus, Injectable } from '@nestjs/common';
import {
  DeliveryAttemptStatus,
  NotificationChannel,
  NotificationStatus,
  type DeliveryAttempt,
  type Notification,
} from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  buildPaginationMeta,
  type PaginationMetaDto,
} from '../common/dto/pagination-query.dto.js';
import { AppException } from '../common/exceptions/app.exception.js';
import {
  deriveCampaignNotificationId,
  deriveDeliveryAttemptId,
  deriveOrderPaidNotificationId,
} from '../common/utils/uuidv5.util.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  assertMatchingNotificationIdentity,
  buildOrderPaidNotificationContent,
  isSupportedNotificationChannel,
  NotificationIntegrityConflictError,
  NotificationRecoveryAnomalyError,
  UnsupportedNotificationChannelError,
  type SupportedNotificationChannel,
} from './notification-content.util.js';
import {
  SmsMockAdapter,
  type FinalDeliveryStatus,
} from './sms-mock.adapter.js';

export interface RecordOrderPaidInput {
  tenantId: string;
  orderId: string;
  userId: string;
  eventTitle: string;
  amount: string;
  paidAt: string;
}

export interface RecordOrderPaidResult {
  notificationId: string;
  isDuplicate: boolean;
  status: 'SUCCESS';
}

export interface ProcessCampaignNotificationInput {
  tenantId: string;
  campaignId: string;
  recipientUserId: string;
  channel: string;
  title: string;
  message: string;
}

export interface ProcessCampaignNotificationResult {
  notificationId: string;
  isDuplicate: boolean;
  finalStatus: FinalDeliveryStatus;
  attemptedAt: Date;
  errorMessage?: string;
}

export interface NotificationResponseItem {
  id: string;
  tenantId: string | null;
  recipientUserId: string;
  title: string;
  message: string;
  channel: NotificationChannel;
  status: NotificationStatus;
  createdAt: string;
  readAt: string | null;
}

export interface PaginatedNotificationsResponse {
  items: NotificationResponseItem[];
  pagination: PaginationMetaDto;
}

export interface DeliveryAttemptResponseItem {
  id: string;
  notificationId: string;
  status: DeliveryAttemptStatus;
  attemptedAt: string;
  resultMessage: string;
}

export interface CampaignDeliveryHistoryResponse {
  notificationId: string;
  tenantId: string;
  campaignId: string;
  recipientUserId: string;
  channel: NotificationChannel;
  status: NotificationStatus;
  createdAt: string;
  readAt: string | null;
  attempts: DeliveryAttemptResponseItem[];
}

function serializeNotification(n: Notification): NotificationResponseItem {
  return {
    id: n.id,
    tenantId: n.tenantId,
    recipientUserId: n.recipientUserId,
    title: n.title,
    message: n.message,
    channel: n.channel,
    status: n.status,
    createdAt: n.createdAt.toISOString(),
    readAt: n.readAt ? n.readAt.toISOString() : null,
  };
}

function serializeAttempt(a: DeliveryAttempt): DeliveryAttemptResponseItem {
  return {
    id: a.id,
    notificationId: a.notificationId,
    status: a.status,
    attemptedAt: a.attemptedAt.toISOString(),
    resultMessage: a.resultMessage,
  };
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly smsMockAdapter: SmsMockAdapter,
  ) {}

  /**
   * Idempotently persists an In-App purchase confirmation for OrderPaid v1.
   * Uses atomic INSERT ... ON CONFLICT (id) DO NOTHING RETURNING id so concurrent
   * deliveries cannot race to create duplicate DeliveryAttempts.
   */
  async recordOrderPaidNotification(
    input: RecordOrderPaidInput,
  ): Promise<RecordOrderPaidResult> {
    const notificationId = deriveOrderPaidNotificationId(
      input.tenantId,
      input.orderId,
    );
    const { title, message } = buildOrderPaidNotificationContent({
      eventTitle: input.eventTitle,
      amount: input.amount,
      paidAt: input.paidAt,
    });
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "notifications" (
          "id",
          "tenant_id",
          "recipient_user_id",
          "title",
          "message",
          "channel",
          "status",
          "created_at",
          "read_at"
        ) VALUES (
          ${notificationId}::uuid,
          ${input.tenantId}::uuid,
          ${input.userId}::uuid,
          ${title},
          ${message},
          'IN_APP'::"NotificationChannel",
          'SUCCESS'::"NotificationStatus",
          ${now},
          NULL
        )
        ON CONFLICT ("id") DO NOTHING
        RETURNING "id"
      `;

      if (inserted.length === 0) {
        const existing = await tx.notification.findUnique({
          where: { id: notificationId },
        });
        if (!existing) {
          throw new NotificationRecoveryAnomalyError(
            `OrderPaid notification ${notificationId} conflicted on insert but could not be reloaded.`,
          );
        }

        assertMatchingNotificationIdentity(
          {
            tenantId: existing.tenantId,
            recipientUserId: existing.recipientUserId,
            channel: existing.channel,
            title: existing.title,
            message: existing.message,
          },
          {
            tenantId: input.tenantId,
            recipientUserId: input.userId,
            channel: NotificationChannel.IN_APP,
            title,
            message,
          },
          notificationId,
        );

        if (existing.status !== NotificationStatus.SUCCESS) {
          throw new NotificationRecoveryAnomalyError(
            `Existing OrderPaid notification ${notificationId} has unexpected status "${existing.status}".`,
          );
        }

        return {
          notificationId,
          isDuplicate: true,
          status: 'SUCCESS' as const,
        };
      }

      const attemptId = deriveDeliveryAttemptId(notificationId, 1);
      await tx.deliveryAttempt.create({
        data: {
          id: attemptId,
          notificationId,
          status: DeliveryAttemptStatus.SUCCESS,
          attemptedAt: now,
          resultMessage: 'In-App purchase confirmation persisted to recipient inbox.',
        },
      });

      return {
        notificationId,
        isDuplicate: false,
        status: 'SUCCESS' as const,
      };
    });
  }

  /**
   * Idempotently processes a CampaignMessageRequested v1 command for IN_APP or SMS_MOCK.
   * On duplicate delivery (including post-commit result-publish recovery), never repeats
   * delivery or creates additional DeliveryAttempts; instead reconstructs the final
   * persisted outcome and final attempt timestamp from the two approved tables.
   */
  async processCampaignMessageNotification(
    input: ProcessCampaignNotificationInput,
  ): Promise<ProcessCampaignNotificationResult> {
    if (!isSupportedNotificationChannel(input.channel)) {
      throw new UnsupportedNotificationChannelError(input.channel);
    }

    const channel: SupportedNotificationChannel = input.channel;
    const notificationId = deriveCampaignNotificationId(
      input.tenantId,
      input.campaignId,
      input.recipientUserId,
    );
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "notifications" (
          "id",
          "tenant_id",
          "recipient_user_id",
          "title",
          "message",
          "channel",
          "status",
          "created_at",
          "read_at"
        ) VALUES (
          ${notificationId}::uuid,
          ${input.tenantId}::uuid,
          ${input.recipientUserId}::uuid,
          ${input.title},
          ${input.message},
          ${channel}::"NotificationChannel",
          'PENDING'::"NotificationStatus",
          ${now},
          NULL
        )
        ON CONFLICT ("id") DO NOTHING
        RETURNING "id"
      `;

      if (inserted.length === 0) {
        const existing = await tx.notification.findUnique({
          where: { id: notificationId },
        });
        if (!existing) {
          throw new NotificationRecoveryAnomalyError(
            `Campaign notification ${notificationId} conflicted on insert but could not be reloaded.`,
          );
        }

        assertMatchingNotificationIdentity(
          {
            tenantId: existing.tenantId,
            recipientUserId: existing.recipientUserId,
            channel: existing.channel,
            title: existing.title,
            message: existing.message,
          },
          {
            tenantId: input.tenantId,
            recipientUserId: input.recipientUserId,
            channel,
            title: input.title,
            message: input.message,
          },
          notificationId,
        );

        const attempts = await tx.deliveryAttempt.findMany({
          where: { notificationId },
          orderBy: [{ attemptedAt: 'asc' }, { id: 'asc' }],
        });

        if (
          existing.status === NotificationStatus.PENDING ||
          attempts.length === 0
        ) {
          throw new NotificationRecoveryAnomalyError(
            `Campaign notification ${notificationId} is in incomplete state (status=${existing.status}, attempts=${attempts.length}).`,
          );
        }

        const finalAttempt = attempts[attempts.length - 1];
        if (String(existing.status) !== String(finalAttempt.status)) {
          throw new NotificationIntegrityConflictError(
            `Campaign notification ${notificationId} status "${existing.status}" does not match final attempt status "${finalAttempt.status}".`,
          );
        }

        const finalStatus: FinalDeliveryStatus =
          existing.status === NotificationStatus.SUCCESS ? 'SUCCESS' : 'FAILED';

        return {
          notificationId,
          isDuplicate: true,
          finalStatus,
          attemptedAt: finalAttempt.attemptedAt,
          ...(finalStatus === 'FAILED'
            ? { errorMessage: finalAttempt.resultMessage.slice(0, 1000) }
            : {}),
        };
      }

      if (channel === 'IN_APP') {
        const attemptId = deriveDeliveryAttemptId(notificationId, 1);
        await tx.deliveryAttempt.create({
          data: {
            id: attemptId,
            notificationId,
            status: DeliveryAttemptStatus.SUCCESS,
            attemptedAt: now,
            resultMessage: 'In-App campaign notification persisted to recipient inbox.',
          },
        });

        await tx.notification.update({
          where: { id: notificationId },
          data: { status: NotificationStatus.SUCCESS },
        });

        return {
          notificationId,
          isDuplicate: false,
          finalStatus: 'SUCCESS' as const,
          attemptedAt: now,
        };
      }

      // SMS_MOCK deterministic local simulation (max 3 total attempts)
      const simulation = this.smsMockAdapter.deliver(now);
      for (const attempt of simulation.attempts) {
        const attemptId = deriveDeliveryAttemptId(
          notificationId,
          attempt.attemptNumber,
        );
        await tx.deliveryAttempt.create({
          data: {
            id: attemptId,
            notificationId,
            status:
              attempt.status === 'SUCCESS'
                ? DeliveryAttemptStatus.SUCCESS
                : DeliveryAttemptStatus.FAILED,
            attemptedAt: attempt.attemptedAt,
            resultMessage: attempt.resultMessage,
          },
        });
      }

      const finalStatusEnum =
        simulation.finalStatus === 'SUCCESS'
          ? NotificationStatus.SUCCESS
          : NotificationStatus.FAILED;

      await tx.notification.update({
        where: { id: notificationId },
        data: { status: finalStatusEnum },
      });

      const finalAttempt = simulation.attempts[simulation.attempts.length - 1];
      return {
        notificationId,
        isDuplicate: false,
        finalStatus: simulation.finalStatus,
        attemptedAt: finalAttempt.attemptedAt,
        ...(simulation.finalStatus === 'FAILED'
          ? { errorMessage: finalAttempt.resultMessage.slice(0, 1000) }
          : {}),
      };
    });
  }

  /**
   * Lists In-App notifications belonging solely to the authenticated user.
   * SMS_MOCK records are strictly excluded.
   */
  async listUserNotifications(
    userId: string,
    page: number,
    limit: number,
  ): Promise<PaginatedNotificationsResponse> {
    const where = {
      recipientUserId: userId,
      channel: NotificationChannel.IN_APP,
      status: NotificationStatus.SUCCESS,
    };

    const [total, rows] = await Promise.all([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      items: rows.map(serializeNotification),
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  /**
   * Lists unread In-App notifications belonging solely to the authenticated user.
   * Excludes read notifications and SMS_MOCK records.
   */
  async listUnreadUserNotifications(
    userId: string,
    page: number,
    limit: number,
  ): Promise<PaginatedNotificationsResponse> {
    const where = {
      recipientUserId: userId,
      channel: NotificationChannel.IN_APP,
      status: NotificationStatus.SUCCESS,
      readAt: null,
    };

    const [total, rows] = await Promise.all([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      items: rows.map(serializeNotification),
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  /**
   * Marks an In-App notification belonging to the authenticated user as read.
   * Repeated requests preserve the original read_at timestamp.
   * Never exposes whether another user's notification or an SMS_MOCK record exists.
   */
  async markNotificationAsRead(
    userId: string,
    notificationId: string,
  ): Promise<NotificationResponseItem> {
    const existing = await this.prisma.notification.findFirst({
      where: {
        id: notificationId,
        recipientUserId: userId,
        channel: NotificationChannel.IN_APP,
        status: NotificationStatus.SUCCESS,
      },
    });

    if (!existing) {
      throw new AppException(
        ERROR_CODES.NOTIFICATION_NOT_FOUND,
        'Notification not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (existing.readAt !== null) {
      return serializeNotification(existing);
    }

    await this.prisma.notification.updateMany({
      where: {
        id: notificationId,
        recipientUserId: userId,
        channel: NotificationChannel.IN_APP,
        status: NotificationStatus.SUCCESS,
        readAt: null,
      },
      data: {
        readAt: new Date(),
      },
    });

    const refreshed = await this.prisma.notification.findFirst({
      where: {
        id: notificationId,
        recipientUserId: userId,
        channel: NotificationChannel.IN_APP,
        status: NotificationStatus.SUCCESS,
      },
    });

    if (!refreshed) {
      throw new AppException(
        ERROR_CODES.NOTIFICATION_NOT_FOUND,
        'Notification not found',
        HttpStatus.NOT_FOUND,
      );
    }

    return serializeNotification(refreshed);
  }

  /**
   * Returns final notification status and chronological delivery attempts for a
   * campaign recipient by deriving the deterministic UUIDv5 notification ID.
   * Caller must already be authorized as OWNER or MANAGER in the active tenant.
   */
  async getCampaignRecipientDeliveryHistory(
    tenantId: string,
    campaignId: string,
    recipientUserId: string,
  ): Promise<CampaignDeliveryHistoryResponse> {
    const notificationId = deriveCampaignNotificationId(
      tenantId,
      campaignId,
      recipientUserId,
    );

    const notification = await this.prisma.notification.findFirst({
      where: {
        id: notificationId,
        tenantId,
        recipientUserId,
      },
    });

    if (!notification) {
      throw new AppException(
        ERROR_CODES.DELIVERY_HISTORY_NOT_FOUND,
        'Campaign notification delivery history not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const attempts = await this.prisma.deliveryAttempt.findMany({
      where: { notificationId },
      orderBy: [{ attemptedAt: 'asc' }, { id: 'asc' }],
    });

    return {
      notificationId: notification.id,
      tenantId,
      campaignId,
      recipientUserId: notification.recipientUserId,
      channel: notification.channel,
      status: notification.status,
      createdAt: notification.createdAt.toISOString(),
      readAt: notification.readAt ? notification.readAt.toISOString() : null,
      attempts: attempts.map(serializeAttempt),
    };
  }
}

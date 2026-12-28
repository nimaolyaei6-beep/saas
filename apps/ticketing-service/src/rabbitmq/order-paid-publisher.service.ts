import {
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import {
  MESSAGE_TYPES,
  ROUTING_KEYS,
  SAAS_EVENTS_EXCHANGE,
  SAAS_EVENTS_EXCHANGE_TYPE,
  SERVICE_NAMES,
  orderPaidMessageSchema,
  type OrderPaidMessage,
} from '@event-saas/messaging-contracts';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { Prisma } from '../../generated/prisma/client.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import { formatBigInt } from '../common/utils/money.util.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { PrismaService } from '../database/prisma.service.js';

export const OUTBOX_BATCH_SIZE = 20;
export const OUTBOX_PUBLISH_INTERVAL_MS = 5_000;
export const OUTBOX_LEASE_SECONDS = 60;
export const OUTBOX_BASE_BACKOFF_MS = 5_000;
export const OUTBOX_MAX_BACKOFF_MS = 300_000;

export function computePublishBackoffMs(attemptCount: number): number {
  const safeAttempts = Math.max(0, Math.min(Math.trunc(attemptCount), 6));
  return Math.min(OUTBOX_BASE_BACKOFF_MS * 2 ** safeAttempts, OUTBOX_MAX_BACKOFF_MS);
}

interface PendingPaymentOutboxRow {
  payment_id: string;
  order_id: string;
  tenant_id: string;
  user_id: string;
  session_id: string;
  event_id: string;
  event_title: string;
  event_category: string;
  amount: bigint | string;
  paid_at: Date;
  order_paid_message_id: string;
  order_paid_publish_attempts: number;
}

export interface PublishBatchSummary {
  claimed: number;
  published: number;
  failed: number;
}

@Injectable()
export class OrderPaidPublisherService implements OnModuleDestroy {
  private readonly logger = new Logger(OrderPaidPublisherService.name);
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private isPublishing = false;
  private isShuttingDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    await this.resetBrokerHandles();
  }

  /**
   * Static interval decorator — never reads process.env at module-import time.
   */
  @Interval('publish-order-paid-events', OUTBOX_PUBLISH_INTERVAL_MS)
  async handleScheduledPublish(): Promise<void> {
    if (this.isShuttingDown || this.isPublishing) {
      return;
    }
    this.isPublishing = true;
    try {
      await this.publishPendingBatch();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `OrderPaid publisher tick failed: ${redactSensitiveText(msg)}`,
      );
    } finally {
      this.isPublishing = false;
    }
  }

  /**
   * Claims due successful payments with unpublished OrderPaid messages using
   * FOR UPDATE SKIP LOCKED, publishes each envelope with persistent delivery
   * and ConfirmChannel publisher confirms, and records published_at or bounded
   * exponential backoff retry state. Never alters Payment SUCCESS or Order PAID.
   */
  async publishPendingBatch(limit = OUTBOX_BATCH_SIZE): Promise<PublishBatchSummary> {
    const claimed = await this.claimDuePayments(limit);
    if (claimed.length === 0) {
      return { claimed: 0, published: 0, failed: 0 };
    }

    let published = 0;
    let failed = 0;

    for (const row of claimed) {
      try {
        const message = this.buildEnvelope(row);
        const channel = await this.ensureConfirmChannel();
        await this.publishWithConfirm(channel, message);

        await this.prisma.payment.update({
          where: { id: row.payment_id },
          data: {
            orderPaidPublishedAt: new Date(),
            orderPaidNextPublishAt: null,
            orderPaidLastError: null,
          },
        });
        published += 1;
      } catch (error) {
        failed += 1;
        const nextAttempts = row.order_paid_publish_attempts + 1;
        const backoffMs = computePublishBackoffMs(nextAttempts);
        const sanitizedError = redactSensitiveText(
          error instanceof Error ? error.message : String(error),
        ).slice(0, 1000);

        this.logger.warn(
          `Failed to publish OrderPaid message ${row.order_paid_message_id} (attempt ${nextAttempts}, retrying in ${backoffMs}ms): ${sanitizedError}`,
        );

        await this.prisma.payment.update({
          where: { id: row.payment_id },
          data: {
            orderPaidPublishAttempts: nextAttempts,
            orderPaidNextPublishAt: new Date(Date.now() + backoffMs),
            orderPaidLastError: sanitizedError,
          },
        });

        await this.resetBrokerHandles();
      }
    }

    return { claimed: claimed.length, published, failed };
  }

  /**
   * Builds and strictly validates the OrderPaid v1 envelope using the shared
   * messaging contract. tenantId lives strictly in the envelope, amount is an
   * exact decimal string, and payload lives under `data`.
   */
  buildEnvelope(row: PendingPaymentOutboxRow): OrderPaidMessage {
    const paidAtIso = new Date(row.paid_at).toISOString();
    const amountBigInt =
      typeof row.amount === 'bigint' ? row.amount : BigInt(row.amount);

    const envelope: OrderPaidMessage = {
      messageId: row.order_paid_message_id,
      messageType: MESSAGE_TYPES.ORDER_PAID,
      version: 1,
      occurredAt: paidAtIso,
      producer: SERVICE_NAMES.TICKETING,
      tenantId: row.tenant_id,
      data: {
        orderId: row.order_id,
        userId: row.user_id,
        sessionId: row.session_id,
        eventId: row.event_id,
        eventTitle: row.event_title,
        eventCategory: row.event_category,
        amount: formatBigInt(amountBigInt),
        paidAt: paidAtIso,
      },
    };

    return orderPaidMessageSchema.parse(envelope) as OrderPaidMessage;
  }

  private async claimDuePayments(limit: number): Promise<PendingPaymentOutboxRow[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<PendingPaymentOutboxRow[]>(
        Prisma.sql`
          SELECT
            p.id AS payment_id,
            p.order_id,
            o.tenant_id,
            o.user_id,
            o.session_id,
            o.event_id,
            o.event_title,
            o.event_category,
            p.amount,
            p.paid_at,
            p.order_paid_message_id,
            p.order_paid_publish_attempts
          FROM payments p
          INNER JOIN orders o ON o.id = p.order_id
          WHERE p.status = 'SUCCESS'
            AND p.order_paid_published_at IS NULL
            AND p.paid_at IS NOT NULL
            AND p.order_paid_message_id IS NOT NULL
            AND (p.order_paid_next_publish_at IS NULL OR p.order_paid_next_publish_at <= NOW())
          ORDER BY p.paid_at ASC, p.id ASC
          LIMIT ${limit}
          FOR UPDATE OF p SKIP LOCKED
        `,
      );

      if (rows.length === 0) {
        return [];
      }

      const paymentIds = rows.map((r) => r.payment_id);
      await tx.$executeRaw(
        Prisma.sql`
          UPDATE payments
          SET order_paid_next_publish_at = NOW() + (${OUTBOX_LEASE_SECONDS} * INTERVAL '1 second')
          WHERE id IN (${Prisma.join(paymentIds.map((id) => Prisma.sql`${id}::uuid`))})
        `,
      );

      return rows;
    });
  }

  private async ensureConfirmChannel(): Promise<ConfirmChannel> {
    if (this.channel) {
      return this.channel;
    }

    const rabbitMqUrl = this.configService.get('RABBITMQ_URL', { infer: true });
    const connection = await connect(rabbitMqUrl, { timeout: 5_000 });
    connection.on('error', (err) => {
      this.logger.warn(
        `RabbitMQ connection error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
      );
      this.channel = null;
      this.connection = null;
    });
    connection.on('close', () => {
      this.channel = null;
      this.connection = null;
    });

    const channel = await connection.createConfirmChannel();
    channel.on('error', (err) => {
      this.logger.warn(
        `RabbitMQ confirm channel error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
      );
      this.channel = null;
    });
    channel.on('close', () => {
      this.channel = null;
    });

    // Assert only the shared durable topic exchange. Never declare consumer queues.
    await channel.assertExchange(SAAS_EVENTS_EXCHANGE, SAAS_EVENTS_EXCHANGE_TYPE, {
      durable: true,
    });

    this.connection = connection;
    this.channel = channel;
    return channel;
  }

  private publishWithConfirm(
    channel: ConfirmChannel,
    message: OrderPaidMessage,
  ): Promise<void> {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    const timestamp = Math.floor(new Date(message.occurredAt).getTime() / 1000);

    return new Promise<void>((resolve, reject) => {
      channel.publish(
        SAAS_EVENTS_EXCHANGE,
        ROUTING_KEYS.ORDER_PAID_V1,
        body,
        {
          persistent: true,
          contentType: 'application/json',
          contentEncoding: 'utf-8',
          messageId: message.messageId,
          type: message.messageType,
          timestamp,
        },
        (err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        },
      );
    });
  }

  private async resetBrokerHandles(): Promise<void> {
    const channel = this.channel;
    const connection = this.connection;
    this.channel = null;
    this.connection = null;

    if (channel) {
      await channel.close().catch(() => undefined);
    }
    if (connection) {
      await connection.close().catch(() => undefined);
    }
  }
}

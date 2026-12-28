import { randomUUID } from 'node:crypto';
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

interface BrokerReturnedMessage {
  fields?: {
    replyCode?: number;
    replyText?: string;
  };
  properties?: {
    messageId?: string;
  };
}

export const OUTBOX_BATCH_SIZE = 20;
export const OUTBOX_PUBLISH_INTERVAL_MS = 5_000;
export const OUTBOX_LEASE_SECONDS = 60;
export const OUTBOX_LEASE_RENEW_INTERVAL_MS = 20_000;
export const OUTBOX_BASE_BACKOFF_MS = 5_000;
export const OUTBOX_MAX_BACKOFF_MS = 300_000;
export const ORDER_PAID_CONFIRM_TIMEOUT_MS = 10_000;

/**
 * Neutral durable retention queue bound to saas.events with the exact OrderPaid v1
 * routing key so published messages are durably retained even before future
 * Notification or Audience consumer services are deployed.
 */
export const ORDER_PAID_RETENTION_QUEUE = 'ticketing.order.paid.v1.queue';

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

interface InFlightPublish {
  returnedReason: string | null;
  settled: boolean;
  timer: NodeJS.Timeout;
  reject: (err: Error) => void;
  resolve: () => void;
}

export interface PublishBatchSummary {
  claimed: number;
  published: number;
  failed: number;
}

export interface PublishBatchOptions {
  leaseSeconds?: number;
  leaseRenewIntervalMs?: number;
  confirmTimeoutMs?: number;
}

@Injectable()
export class OrderPaidPublisherService implements OnModuleDestroy {
  private readonly logger = new Logger(OrderPaidPublisherService.name);
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private readonly inFlightPublishes = new Map<string, InFlightPublish>();
  private isPublishing = false;
  private isShuttingDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    await this.resetBrokerHandles(new Error('Publisher shutting down'));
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
   * FOR UPDATE SKIP LOCKED and a unique claimToken + lease expiration on each row.
   * Renews the active claim lease via heartbeat while publishing, publishes with
   * persistent + mandatory delivery and ConfirmChannel confirms, and fences ALL
   * finalization / failure updates on `orderPaidClaimToken` + `orderPaidPublishedAt: null`
   * so a stale worker can never overwrite a newer owner or double-mark completion.
   */
  async publishPendingBatch(
    limit = OUTBOX_BATCH_SIZE,
    options: PublishBatchOptions = {},
  ): Promise<PublishBatchSummary> {
    const leaseSeconds = options.leaseSeconds ?? OUTBOX_LEASE_SECONDS;
    const leaseRenewIntervalMs =
      options.leaseRenewIntervalMs ?? OUTBOX_LEASE_RENEW_INTERVAL_MS;
    const confirmTimeoutMs =
      options.confirmTimeoutMs ?? ORDER_PAID_CONFIRM_TIMEOUT_MS;
    const claimToken = randomUUID();

    const claimed = await this.claimDuePayments(limit, claimToken, leaseSeconds);
    if (claimed.length === 0) {
      return { claimed: 0, published: 0, failed: 0 };
    }

    let published = 0;
    let failed = 0;

    for (const row of claimed) {
      const heartbeat = this.startClaimLeaseHeartbeat(
        row.payment_id,
        claimToken,
        leaseSeconds,
        leaseRenewIntervalMs,
      );

      try {
        const message = this.buildEnvelope(row);
        const channel = await this.ensureConfirmChannel();
        await this.publishMandatoryWithConfirm(channel, message, confirmTimeoutMs);

        const finalized = await this.prisma.payment.updateMany({
          where: {
            id: row.payment_id,
            orderPaidClaimToken: claimToken,
            orderPaidPublishedAt: null,
          },
          data: {
            orderPaidPublishedAt: new Date(),
            orderPaidNextPublishAt: null,
            orderPaidLastError: null,
            orderPaidClaimToken: null,
            orderPaidClaimExpiresAt: null,
          },
        });

        if (finalized.count === 1) {
          published += 1;
        } else {
          this.logger.warn(
            `Stale OrderPaid owner ${claimToken} skipped finalization for payment ${row.payment_id} (ownership changed or already published).`,
          );
        }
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

        const updated = await this.prisma.payment.updateMany({
          where: {
            id: row.payment_id,
            orderPaidClaimToken: claimToken,
            orderPaidPublishedAt: null,
          },
          data: {
            orderPaidPublishAttempts: nextAttempts,
            orderPaidNextPublishAt: new Date(Date.now() + backoffMs),
            orderPaidLastError: sanitizedError,
            orderPaidClaimToken: null,
            orderPaidClaimExpiresAt: null,
          },
        });

        if (updated.count !== 1) {
          this.logger.warn(
            `Stale OrderPaid owner ${claimToken} skipped failure update for payment ${row.payment_id} (ownership changed or already published).`,
          );
        }

        await this.resetBrokerHandles(
          error instanceof Error ? error : new Error(sanitizedError),
        );
      } finally {
        await heartbeat.stop();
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

  /**
   * Asserts the required durable OrderPaid RabbitMQ topology:
   * - Exchange: saas.events (durable topic)
   * - Durable retention queue: ticketing.order.paid.v1.queue
   * - Binding: routing key ticketing.order.paid.v1
   */
  async assertOrderPaidTopology(channel: ConfirmChannel): Promise<void> {
    await channel.assertExchange(SAAS_EVENTS_EXCHANGE, SAAS_EVENTS_EXCHANGE_TYPE, {
      durable: true,
    });
    await channel.assertQueue(ORDER_PAID_RETENTION_QUEUE, {
      durable: true,
    });
    await channel.bindQueue(
      ORDER_PAID_RETENTION_QUEUE,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.ORDER_PAID_V1,
    );
  }

  async renewClaimLease(
    paymentId: string,
    claimToken: string,
    leaseSeconds = OUTBOX_LEASE_SECONDS,
  ): Promise<boolean> {
    const renewed = await this.prisma.$executeRaw(
      Prisma.sql`
        UPDATE payments
        SET order_paid_claim_expires_at = NOW() + (${leaseSeconds} * INTERVAL '1 second')
        WHERE id = ${paymentId}::uuid
          AND order_paid_claim_token = ${claimToken}::uuid
          AND order_paid_published_at IS NULL
      `,
    );
    return Number(renewed) === 1;
  }

  private startClaimLeaseHeartbeat(
    paymentId: string,
    claimToken: string,
    leaseSeconds: number,
    intervalMs: number,
  ): { stop: () => Promise<void> } {
    if (intervalMs <= 0) {
      return { stop: async () => undefined };
    }

    let stopped = false;
    let inFlight: Promise<void> | null = null;

    const timer = setInterval(() => {
      if (stopped || inFlight) {
        return;
      }
      inFlight = this.renewClaimLease(paymentId, claimToken, leaseSeconds)
        .then(() => undefined)
        .catch((error: unknown) => {
          const msg = error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `OrderPaid lease renewal failed for payment ${paymentId}: ${redactSensitiveText(msg)}`,
          );
        })
        .finally(() => {
          inFlight = null;
        });
    }, intervalMs);
    timer.unref?.();

    return {
      stop: async () => {
        stopped = true;
        clearInterval(timer);
        if (inFlight) {
          await inFlight;
        }
      },
    };
  }

  private async claimDuePayments(
    limit: number,
    claimToken: string,
    leaseSeconds: number,
  ): Promise<PendingPaymentOutboxRow[]> {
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
            AND (p.order_paid_claim_expires_at IS NULL OR p.order_paid_claim_expires_at <= NOW())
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
          SET order_paid_claim_token = ${claimToken}::uuid,
              order_paid_claim_expires_at = NOW() + (${leaseSeconds} * INTERVAL '1 second')
          WHERE id IN (${Prisma.join(paymentIds.map((id) => Prisma.sql`${id}::uuid`))})
            AND order_paid_published_at IS NULL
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
      this.rejectAllInFlight(
        err instanceof Error ? err : new Error('RabbitMQ connection error'),
      );
      this.channel = null;
      this.connection = null;
    });
    connection.on('close', () => {
      this.rejectAllInFlight(new Error('RabbitMQ connection closed before confirmation'));
      this.channel = null;
      this.connection = null;
    });

    const channel = await connection.createConfirmChannel();
    channel.on('error', (err) => {
      this.logger.warn(
        `RabbitMQ confirm channel error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
      );
      this.rejectAllInFlight(
        err instanceof Error ? err : new Error('RabbitMQ confirm channel error'),
      );
      this.channel = null;
    });
    channel.on('close', () => {
      this.rejectAllInFlight(new Error('RabbitMQ confirm channel closed before confirmation'));
      this.channel = null;
    });
    channel.on('return', (msg: BrokerReturnedMessage) => {
      this.handleReturnedMessage(msg);
    });

    await this.assertOrderPaidTopology(channel);

    this.connection = connection;
    this.channel = channel;
    return channel;
  }

  private handleReturnedMessage(msg: BrokerReturnedMessage): void {
    const messageId = msg?.properties?.messageId;
    const replyCode = msg?.fields?.replyCode ?? 312;
    const replyText = msg?.fields?.replyText ?? 'NO_ROUTE';
    const reason = `OrderPaid message was returned as unroutable by RabbitMQ (${replyCode} ${replyText})`;

    if (typeof messageId === 'string' && messageId.length > 0) {
      const pending = this.inFlightPublishes.get(messageId);
      if (pending) {
        pending.returnedReason = reason;
        if (!pending.settled) {
          pending.settled = true;
          clearTimeout(pending.timer);
          this.inFlightPublishes.delete(messageId);
          pending.reject(new Error(`${reason} [messageId=${messageId}]`));
        }
      }
      return;
    }

    // Defensive fallback if broker returned a message without a correlated messageId.
    this.rejectAllInFlight(new Error(reason));
  }

  private publishMandatoryWithConfirm(
    channel: ConfirmChannel,
    message: OrderPaidMessage,
    confirmTimeoutMs = ORDER_PAID_CONFIRM_TIMEOUT_MS,
  ): Promise<void> {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    const timestamp = Math.floor(new Date(message.occurredAt).getTime() / 1000);
    const messageId = message.messageId;

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.inFlightPublishes.get(messageId);
        if (entry && !entry.settled) {
          entry.settled = true;
          this.inFlightPublishes.delete(messageId);
          reject(
            new Error(
              `Timed out waiting for RabbitMQ publisher confirm (${confirmTimeoutMs}ms) [messageId=${messageId}]`,
            ),
          );
        }
      }, confirmTimeoutMs);
      timer.unref?.();

      const entry: InFlightPublish = {
        returnedReason: null,
        settled: false,
        timer,
        resolve,
        reject,
      };
      this.inFlightPublishes.set(messageId, entry);

      try {
        channel.publish(
          SAAS_EVENTS_EXCHANGE,
          ROUTING_KEYS.ORDER_PAID_V1,
          body,
          {
            persistent: true,
            mandatory: true,
            contentType: 'application/json',
            contentEncoding: 'utf-8',
            messageId,
            type: message.messageType,
            timestamp,
          },
          (err) => {
            if (entry.settled) {
              return;
            }
            entry.settled = true;
            clearTimeout(entry.timer);
            this.inFlightPublishes.delete(messageId);

            if (err) {
              entry.reject(
                err instanceof Error
                  ? err
                  : new Error('RabbitMQ broker NACKed OrderPaid publish'),
              );
              return;
            }

            if (entry.returnedReason) {
              entry.reject(new Error(`${entry.returnedReason} [messageId=${messageId}]`));
              return;
            }

            entry.resolve();
          },
        );
      } catch (syncError) {
        if (!entry.settled) {
          entry.settled = true;
          clearTimeout(entry.timer);
          this.inFlightPublishes.delete(messageId);
          entry.reject(
            syncError instanceof Error ? syncError : new Error(String(syncError)),
          );
        }
      }
    });
  }

  private rejectAllInFlight(error: Error): void {
    for (const [messageId, entry] of this.inFlightPublishes.entries()) {
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightPublishes.delete(messageId);
    }
  }

  private async resetBrokerHandles(reason?: Error): Promise<void> {
    if (reason) {
      this.rejectAllInFlight(reason);
    }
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

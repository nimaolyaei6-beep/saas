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
  venue_city_snapshot: string | null;
  amount: bigint | string;
  paid_at: Date;
  order_paid_message_id: string;
  order_paid_publish_attempts: number;
}

interface InFlightPublish {
  channel: ConfirmChannel;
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

interface BatchLeaseHeartbeat {
  isOwnershipLost: (paymentId: string) => boolean;
  waitForInFlight: () => Promise<void>;
  settleAndRelease: (paymentId: string) => Promise<boolean>;
  markReleased: (paymentId: string) => void;
  stop: () => Promise<void>;
}

@Injectable()
export class OrderPaidPublisherService implements OnModuleDestroy {
  private readonly logger = new Logger(OrderPaidPublisherService.name);
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private channelInitPromise: Promise<ConfirmChannel> | null = null;
  private activeBatchPromise: Promise<PublishBatchSummary> | null = null;
  private rerunRequested = false;
  private readonly inFlightPublishes = new Map<string, InFlightPublish>();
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
    if (this.isShuttingDown || this.activeBatchPromise) {
      return;
    }
    try {
      await this.publishPendingBatch();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `OrderPaid publisher tick failed: ${redactSensitiveText(msg)}`,
      );
    }
  }

  /**
   * Single-flight coordinator for publishing pending OrderPaid messages.
   * Overlapping calls (e.g., @Interval tick racing a post-commit payOrder() nudge)
   * share the active run instead of opening competing batch loops or duplicate publishes.
   */
  async publishPendingBatch(
    limit = OUTBOX_BATCH_SIZE,
    options: PublishBatchOptions = {},
  ): Promise<PublishBatchSummary> {
    if (this.isShuttingDown) {
      return { claimed: 0, published: 0, failed: 0 };
    }

    if (this.activeBatchPromise) {
      this.rerunRequested = true;
      return this.activeBatchPromise;
    }

    const run = this.executeSingleFlightBatches(limit, options).finally(() => {
      if (this.activeBatchPromise === run) {
        this.activeBatchPromise = null;
      }
    });
    this.activeBatchPromise = run;
    return run;
  }

  private async executeSingleFlightBatches(
    limit: number,
    options: PublishBatchOptions,
  ): Promise<PublishBatchSummary> {
    const total: PublishBatchSummary = { claimed: 0, published: 0, failed: 0 };

    while (!this.isShuttingDown) {
      this.rerunRequested = false;
      const pass = await this.runPublishBatch(limit, options);
      total.claimed += pass.claimed;
      total.published += pass.published;
      total.failed += pass.failed;

      if (!this.rerunRequested || pass.claimed === 0) {
        break;
      }
    }

    return total;
  }

  /**
   * Claims due successful payments with unpublished OrderPaid messages using
   * FOR UPDATE SKIP LOCKED and a unique claimToken + lease expiration on each row.
   * Maintains a single heartbeat renewing ALL remaining claimed payments in the batch
   * so queued items never lose their lease while waiting for earlier confirms.
   * Tracks `renewClaimLease` returning false or rejecting per payment: once ownership is
   * lost or uncertain, no new publication is initiated and no state update overwrites the row.
   * Delivers at-least-once semantics via persistent + mandatory ConfirmChannel publishes.
   */
  private async runPublishBatch(
    limit: number,
    options: PublishBatchOptions,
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

    const heartbeat = this.startBatchLeaseHeartbeat(
      claimed.map((row) => row.payment_id),
      claimToken,
      leaseSeconds,
      leaseRenewIntervalMs,
    );

    try {
      for (const row of claimed) {
        if (this.isShuttingDown || heartbeat.isOwnershipLost(row.payment_id)) {
          heartbeat.markReleased(row.payment_id);
          if (heartbeat.isOwnershipLost(row.payment_id)) {
            this.logger.warn(
              `OrderPaid owner ${claimToken} lost lease for payment ${row.payment_id} before publishing; skipping.`,
            );
          }
          continue;
        }

        let usedChannel: ConfirmChannel | null = null;
        try {
          const message = this.buildEnvelope(row);
          const channel = await this.ensureConfirmChannel();
          await heartbeat.waitForInFlight();

          if (this.isShuttingDown || heartbeat.isOwnershipLost(row.payment_id)) {
            this.logger.warn(
              `OrderPaid owner ${claimToken} lost lease for payment ${row.payment_id} before broker publish; skipping.`,
            );
            continue;
          }

          usedChannel = channel;
          await this.publishMandatoryWithConfirm(channel, message, confirmTimeoutMs);

          if (await heartbeat.settleAndRelease(row.payment_id)) {
            this.logger.warn(
              `Stale OrderPaid owner ${claimToken} skipped finalization for payment ${row.payment_id} (lease renewal reported ownership lost while publish was in flight).`,
            );
            continue;
          }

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
          if (await heartbeat.settleAndRelease(row.payment_id)) {
            this.logger.warn(
              `Stale OrderPaid owner ${claimToken} skipped failure update for payment ${row.payment_id} (ownership lost).`,
            );
            continue;
          }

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

          // Only reset the specific channel instance that failed — never invalidate a newer channel.
          if (usedChannel) {
            await this.resetBrokerHandles(
              error instanceof Error ? error : new Error(sanitizedError),
              usedChannel,
            );
          }
        } finally {
          heartbeat.markReleased(row.payment_id);
        }
      }
    } finally {
      await heartbeat.stop();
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
        venueCity: row.venue_city_snapshot ?? null,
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

  private startBatchLeaseHeartbeat(
    paymentIds: readonly string[],
    claimToken: string,
    leaseSeconds: number,
    intervalMs: number,
  ): BatchLeaseHeartbeat {
    const activeIds = new Set<string>(paymentIds);
    const lostIds = new Set<string>();

    if (intervalMs <= 0 || activeIds.size === 0) {
      return {
        isOwnershipLost: (id) => lostIds.has(id),
        waitForInFlight: async () => undefined,
        settleAndRelease: async (id) => {
          activeIds.delete(id);
          return lostIds.has(id);
        },
        markReleased: (id) => {
          activeIds.delete(id);
        },
        stop: async () => undefined,
      };
    }

    let stopped = false;
    let inFlight: Promise<void> | null = null;

    const timer = setInterval(() => {
      if (stopped || inFlight || activeIds.size === 0) {
        return;
      }
      const snapshot = [...activeIds];
      inFlight = Promise.all(
        snapshot.map(async (paymentId) => {
          if (!activeIds.has(paymentId) || stopped) {
            return;
          }
          try {
            const ok = await this.renewClaimLease(paymentId, claimToken, leaseSeconds);
            if (!ok) {
              lostIds.add(paymentId);
              activeIds.delete(paymentId);
              this.logger.warn(
                `OrderPaid lease renewal returned false for payment ${paymentId}; marking ownership lost.`,
              );
            }
          } catch (error) {
            lostIds.add(paymentId);
            activeIds.delete(paymentId);
            const msg = error instanceof Error ? error.message : String(error);
            this.logger.warn(
              `OrderPaid lease renewal failed for payment ${paymentId}; treating ownership as uncertain and stopping further processing for this claim: ${redactSensitiveText(msg)}`,
            );
          }
        }),
      )
        .then(() => undefined)
        .finally(() => {
          inFlight = null;
        });
    }, intervalMs);
    timer.unref?.();

    const waitForInFlight = async (): Promise<void> => {
      const current = inFlight;
      if (current) {
        await current;
      }
    };

    return {
      isOwnershipLost: (id) => lostIds.has(id),
      waitForInFlight,
      settleAndRelease: async (id) => {
        await waitForInFlight();
        activeIds.delete(id);
        return lostIds.has(id);
      },
      markReleased: (id) => {
        activeIds.delete(id);
      },
      stop: async () => {
        stopped = true;
        clearInterval(timer);
        await waitForInFlight();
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
            o.venue_city_snapshot,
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

    if (this.channelInitPromise) {
      return this.channelInitPromise;
    }

    const initPromise = this.initializeConfirmChannel().finally(() => {
      if (this.channelInitPromise === initPromise) {
        this.channelInitPromise = null;
      }
    });
    this.channelInitPromise = initPromise;
    return initPromise;
  }

  private async initializeConfirmChannel(): Promise<ConfirmChannel> {
    const rabbitMqUrl = this.configService.get('RABBITMQ_URL', { infer: true });
    const connection = await connect(rabbitMqUrl, { timeout: 5_000 });
    let createdChannel: ConfirmChannel | null = null;

    connection.on('error', (err) => {
      this.logger.warn(
        `RabbitMQ connection error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
      );
      if (createdChannel) {
        this.rejectInFlightForChannel(
          createdChannel,
          err instanceof Error ? err : new Error('RabbitMQ connection error'),
        );
      }
      if (this.channel === createdChannel) {
        this.channel = null;
      }
      if (this.connection === connection) {
        this.connection = null;
      }
    });
    connection.on('close', () => {
      if (createdChannel) {
        this.rejectInFlightForChannel(
          createdChannel,
          new Error('RabbitMQ connection closed before confirmation'),
        );
      }
      if (this.channel === createdChannel) {
        this.channel = null;
      }
      if (this.connection === connection) {
        this.connection = null;
      }
    });

    try {
      const channel = await connection.createConfirmChannel();
      createdChannel = channel;

      channel.on('error', (err) => {
        this.logger.warn(
          `RabbitMQ confirm channel error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
        );
        this.rejectInFlightForChannel(
          channel,
          err instanceof Error ? err : new Error('RabbitMQ confirm channel error'),
        );
        if (this.channel === channel) {
          this.channel = null;
        }
      });
      channel.on('close', () => {
        this.rejectInFlightForChannel(
          channel,
          new Error('RabbitMQ confirm channel closed before confirmation'),
        );
        if (this.channel === channel) {
          this.channel = null;
        }
      });
      channel.on('return', (msg: BrokerReturnedMessage) => {
        this.handleReturnedMessage(msg, channel);
      });

      await this.assertOrderPaidTopology(channel);

      this.connection = connection;
      this.channel = channel;
      return channel;
    } catch (error) {
      if (createdChannel) {
        await createdChannel.close().catch(() => undefined);
      }
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  private handleReturnedMessage(
    msg: BrokerReturnedMessage,
    sourceChannel?: ConfirmChannel,
  ): void {
    const messageId = msg?.properties?.messageId;
    const replyCode = msg?.fields?.replyCode ?? 312;
    const replyText = msg?.fields?.replyText ?? 'NO_ROUTE';
    const reason = `OrderPaid message was returned as unroutable by RabbitMQ (${replyCode} ${replyText})`;

    if (typeof messageId === 'string' && messageId.length > 0) {
      const pending = this.inFlightPublishes.get(messageId);
      if (pending && (!sourceChannel || pending.channel === sourceChannel)) {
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
    if (sourceChannel) {
      this.rejectInFlightForChannel(sourceChannel, new Error(reason));
    } else {
      this.rejectAllInFlight(new Error(reason));
    }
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
        channel,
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
            if (this.inFlightPublishes.get(messageId) === entry) {
              this.inFlightPublishes.delete(messageId);
            }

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
          if (this.inFlightPublishes.get(messageId) === entry) {
            this.inFlightPublishes.delete(messageId);
          }
          entry.reject(
            syncError instanceof Error ? syncError : new Error(String(syncError)),
          );
        }
      }
    });
  }

  private rejectInFlightForChannel(channel: ConfirmChannel, error: Error): void {
    for (const [messageId, entry] of this.inFlightPublishes.entries()) {
      if (entry.channel !== channel) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightPublishes.delete(messageId);
    }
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

  private async resetBrokerHandles(
    reason?: Error,
    expectedChannel?: ConfirmChannel,
  ): Promise<void> {
    if (expectedChannel) {
      if (reason) {
        this.rejectInFlightForChannel(expectedChannel, reason);
      }
      // Never close or clear handles that were already replaced by a newer channel instance.
      if (this.channel !== expectedChannel) {
        return;
      }
      const connection = this.connection;
      this.channel = null;
      this.connection = null;

      await expectedChannel.close().catch(() => undefined);
      if (connection) {
        await connection.close().catch(() => undefined);
      }
      return;
    }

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

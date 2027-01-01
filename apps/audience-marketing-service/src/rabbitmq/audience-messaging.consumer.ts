import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ROUTING_KEYS,
  SAAS_EVENTS_EXCHANGE,
  SAAS_EVENTS_EXCHANGE_TYPE,
  campaignDeliveryResultMessageSchema,
  orderPaidMessageSchema,
} from '@event-saas/messaging-contracts';
import {
  connect,
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
} from 'amqplib';
import {
  CampaignsService,
  type FinalDeliveryResultStatus,
} from '../campaigns/campaigns.service.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { CustomersService } from '../customers/customers.service.js';

export const AUDIENCE_DLX_EXCHANGE = 'audience.dlx' as const;
export const AUDIENCE_ORDER_PAID_QUEUE = 'audience.order.paid.v1.queue' as const;
export const AUDIENCE_ORDER_PAID_DLQ = 'audience.order.paid.v1.dlq' as const;
export const AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE =
  'audience.campaign.delivery-result.v1.queue' as const;
export const AUDIENCE_CAMPAIGN_DELIVERY_RESULT_DLQ =
  'audience.campaign.delivery-result.v1.dlq' as const;

export const MAX_CONSUMER_RETRIES = 3;
export const RETRY_COUNT_HEADER = 'x-audience-retry-count';
export const CONSUMER_RECONNECT_DELAY_MS = 5_000;
export const CONSUMER_RECONNECT_MAX_DELAY_MS = 60_000;
export const CONSUMER_RETRY_CONFIRM_TIMEOUT_MS = 10_000;
export const CONSUMER_PREFETCH = 10;

export function computeConsumerReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.min(Math.trunc(attempt), 10));
  return Math.min(
    CONSUMER_RECONNECT_DELAY_MS * 2 ** safeAttempt,
    CONSUMER_RECONNECT_MAX_DELAY_MS,
  );
}

export type MessageProcessingDecision =
  | { action: 'ACK' }
  | { action: 'DLQ'; reason: string }
  | { action: 'RETRY'; nextRetryCount: number; reason: string };

interface BrokerReturnedMessage {
  fields?: {
    replyCode?: number;
    replyText?: string;
  };
}

interface InFlightRetryConfirm {
  channel: ConfirmChannel;
  settled: boolean;
  timer: NodeJS.Timeout;
  resolve: () => void;
  reject: (err: Error) => void;
}

function readRetryCount(msg: ConsumeMessage): number {
  const raw = msg.properties.headers?.[RETRY_COUNT_HEADER];
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    return Number(raw);
  }
  return 0;
}

@Injectable()
export class AudienceMessagingConsumerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AudienceMessagingConsumerService.name);
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private consumerTags: string[] = [];
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private isConnecting = false;
  private isShuttingDown = false;
  private nextRetrySeq = 0;
  private readonly inFlightRetries = new Map<number, InFlightRetryConfirm>();

  constructor(
    private readonly configService: ConfigService<AppEnvConfig, true>,
    private readonly customersService: CustomersService,
    private readonly campaignsService: CampaignsService,
  ) {}

  onModuleInit(): void {
    if (
      process.env.NODE_ENV === 'test' &&
      process.env.AUDIENCE_ENABLE_CONSUMER !== 'true'
    ) {
      return;
    }
    this.scheduleConnect(0);
  }

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectAllInFlightRetries(
      new Error('Audience RabbitMQ consumer shutting down'),
    );
    await this.closeHandles();
  }

  /**
   * Asserts Audience-owned durable queues and DLQs bound to the shared saas.events
   * topic exchange. Never creates Notification queues or alters Ticketing's queue.
   */
  async assertAudienceTopology(channel: ConfirmChannel): Promise<void> {
    await channel.assertExchange(SAAS_EVENTS_EXCHANGE, SAAS_EVENTS_EXCHANGE_TYPE, {
      durable: true,
    });
    await channel.assertExchange(AUDIENCE_DLX_EXCHANGE, 'direct', {
      durable: true,
    });

    await channel.assertQueue(AUDIENCE_ORDER_PAID_DLQ, { durable: true });
    await channel.bindQueue(
      AUDIENCE_ORDER_PAID_DLQ,
      AUDIENCE_DLX_EXCHANGE,
      AUDIENCE_ORDER_PAID_QUEUE,
    );
    await channel.assertQueue(AUDIENCE_ORDER_PAID_QUEUE, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': AUDIENCE_DLX_EXCHANGE,
        'x-dead-letter-routing-key': AUDIENCE_ORDER_PAID_QUEUE,
      },
    });
    await channel.bindQueue(
      AUDIENCE_ORDER_PAID_QUEUE,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.ORDER_PAID_V1,
    );

    await channel.assertQueue(AUDIENCE_CAMPAIGN_DELIVERY_RESULT_DLQ, {
      durable: true,
    });
    await channel.bindQueue(
      AUDIENCE_CAMPAIGN_DELIVERY_RESULT_DLQ,
      AUDIENCE_DLX_EXCHANGE,
      AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE,
    );
    await channel.assertQueue(AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': AUDIENCE_DLX_EXCHANGE,
        'x-dead-letter-routing-key': AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE,
      },
    });
    await channel.bindQueue(
      AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.CAMPAIGN_DELIVERY_RESULT_V1,
    );
  }

  /**
   * Pure decision handler for OrderPaid v1 messages.
   * Invalid JSON/schema/version messages go directly to DLQ without infinite retry.
   * Transient DB errors retry up to MAX_CONSUMER_RETRIES before dead-lettering.
   */
  async processOrderPaidMessage(
    rawBuffer: Buffer,
    retryCount = 0,
  ): Promise<MessageProcessingDecision> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBuffer.toString('utf8'));
    } catch {
      return { action: 'DLQ', reason: 'Malformed JSON payload' };
    }

    const validated = orderPaidMessageSchema.safeParse(parsedJson);
    if (!validated.success) {
      return {
        action: 'DLQ',
        reason: `OrderPaid schema validation failed: ${validated.error.issues.map((i) => i.message).join('; ').slice(0, 300)}`,
      };
    }

    const envelope = validated.data;
    try {
      await this.customersService.recordOrderPaid({
        tenantId: envelope.tenantId,
        orderId: envelope.data.orderId,
        userId: envelope.data.userId,
        sessionId: envelope.data.sessionId,
        eventId: envelope.data.eventId,
        eventTitle: envelope.data.eventTitle,
        eventCategory: envelope.data.eventCategory,
        city: envelope.data.venueCity ?? null,
        amount: envelope.data.amount,
        paidAt: envelope.data.paidAt,
      });
      return { action: 'ACK' };
    } catch (error) {
      const sanitized = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
      ).slice(0, 300);
      if (retryCount >= MAX_CONSUMER_RETRIES) {
        return {
          action: 'DLQ',
          reason: `OrderPaid processing exhausted retries (${MAX_CONSUMER_RETRIES}): ${sanitized}`,
        };
      }
      return {
        action: 'RETRY',
        nextRetryCount: retryCount + 1,
        reason: sanitized,
      };
    }
  }

  /**
   * Pure decision handler for CampaignDeliveryResult v1 messages.
   * Strictly enforces final statuses SUCCESS or FAILED (rejecting intermediate SENT/DELIVERED).
   */
  async processCampaignDeliveryResultMessage(
    rawBuffer: Buffer,
    retryCount = 0,
  ): Promise<MessageProcessingDecision> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBuffer.toString('utf8'));
    } catch {
      return { action: 'DLQ', reason: 'Malformed JSON payload' };
    }

    const validated = campaignDeliveryResultMessageSchema.safeParse(parsedJson);
    if (!validated.success) {
      return {
        action: 'DLQ',
        reason: `CampaignDeliveryResult schema validation failed: ${validated.error.issues.map((i) => i.message).join('; ').slice(0, 300)}`,
      };
    }

    const envelope = validated.data;
    const status = envelope.data.status;
    if (status !== 'SUCCESS' && status !== 'FAILED') {
      return {
        action: 'DLQ',
        reason: `Unsupported non-final delivery status "${status}"; Audience accepts only SUCCESS or FAILED`,
      };
    }

    try {
      const outcome = await this.campaignsService.applyDeliveryResult({
        tenantId: envelope.tenantId,
        resultMessageId: envelope.messageId,
        campaignId: envelope.data.campaignId,
        recipientUserId: envelope.data.recipientUserId,
        status: status as FinalDeliveryResultStatus,
        attemptedAt: envelope.data.attemptedAt,
        errorMessage: envelope.data.errorMessage ?? null,
      });

      if (outcome.kind === 'REJECTED') {
        return { action: 'DLQ', reason: outcome.reason };
      }

      return { action: 'ACK' };
    } catch (error) {
      const sanitized = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
      ).slice(0, 300);
      if (retryCount >= MAX_CONSUMER_RETRIES) {
        return {
          action: 'DLQ',
          reason: `CampaignDeliveryResult processing exhausted retries (${MAX_CONSUMER_RETRIES}): ${sanitized}`,
        };
      }
      return {
        action: 'RETRY',
        nextRetryCount: retryCount + 1,
        reason: sanitized,
      };
    }
  }

  /**
   * Publishes a retry message durably to the original queue on the ConfirmChannel
   * with persistent=true and mandatory=true, resolving ONLY after broker confirm ACK
   * and rejecting on NACK, basic.return, channel error/close, or timeout.
   * Original message content and identifiers (messageId, correlationId, type, timestamp)
   * are preserved unchanged; only x-audience-retry-count is updated.
   */
  publishRetryWithConfirm(
    channel: ConfirmChannel,
    queueName: string,
    msg: ConsumeMessage,
    nextRetryCount: number,
    confirmTimeoutMs = CONSUMER_RETRY_CONFIRM_TIMEOUT_MS,
  ): Promise<void> {
    const seq = ++this.nextRetrySeq;

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.inFlightRetries.get(seq);
        if (pending && !pending.settled) {
          pending.settled = true;
          this.inFlightRetries.delete(seq);
          reject(
            new Error(
              `Timed out waiting for RabbitMQ retry publish confirm (${confirmTimeoutMs}ms) on ${queueName}`,
            ),
          );
        }
      }, confirmTimeoutMs);
      timer.unref?.();

      const entry: InFlightRetryConfirm = {
        channel,
        settled: false,
        timer,
        resolve,
        reject,
      };
      this.inFlightRetries.set(seq, entry);

      try {
        channel.publish(
          '',
          queueName,
          msg.content,
          {
            persistent: true,
            mandatory: true,
            contentType: msg.properties.contentType ?? 'application/json',
            contentEncoding: msg.properties.contentEncoding ?? 'utf-8',
            messageId: msg.properties.messageId,
            correlationId: msg.properties.correlationId,
            type: msg.properties.type,
            timestamp: msg.properties.timestamp,
            headers: {
              ...(msg.properties.headers ?? {}),
              [RETRY_COUNT_HEADER]: nextRetryCount,
            },
          },
          (err) => {
            if (entry.settled) {
              return;
            }
            entry.settled = true;
            clearTimeout(entry.timer);
            this.inFlightRetries.delete(seq);

            if (err) {
              entry.reject(
                err instanceof Error
                  ? err
                  : new Error(
                      `RabbitMQ broker NACKed retry publish on ${queueName}`,
                    ),
              );
              return;
            }

            entry.resolve();
          },
        );
      } catch (syncError) {
        if (!entry.settled) {
          entry.settled = true;
          clearTimeout(entry.timer);
          this.inFlightRetries.delete(seq);
          entry.reject(
            syncError instanceof Error
              ? syncError
              : new Error(String(syncError)),
          );
        }
      }
    });
  }

  /**
   * Settles a consumed delivery strictly according to decision semantics:
   * - ACK: Only after processing succeeded, OR after retry publish received broker confirm.
   * - NACK(requeue=false): Only for DLQ decisions (routes to audience.dlx -> DLQ).
   * - Unacked + channel recycle/backoff: When retry publish fails/NACKs/returns/times out.
   *   Closing the consumer channel causes RabbitMQ to requeue the unacked delivery without
   *   losing it or entering an immediate tight retry loop.
   */
  async applyDecision(
    channel: ConfirmChannel,
    queueName: string,
    msg: ConsumeMessage,
    decision: MessageProcessingDecision,
    connection?: ChannelModel,
  ): Promise<void> {
    if (this.isShuttingDown || this.channel !== channel) {
      this.logger.warn(
        `Skipping delivery settlement on ${queueName} because consumer channel is no longer active.`,
      );
      return;
    }

    try {
      if (decision.action === 'ACK') {
        channel.ack(msg);
        return;
      }

      if (decision.action === 'RETRY') {
        this.logger.warn(
          `Retrying message on ${queueName} (attempt ${decision.nextRetryCount}/${MAX_CONSUMER_RETRIES}): ${decision.reason}`,
        );
        try {
          await this.publishRetryWithConfirm(
            channel,
            queueName,
            msg,
            decision.nextRetryCount,
          );
        } catch (retryError) {
          const retryMsg =
            retryError instanceof Error
              ? retryError.message
              : String(retryError);
          this.logger.error(
            `Confirmed retry publish failed on ${queueName}; leaving original message unacknowledged and recycling channel for safe requeue: ${redactSensitiveText(retryMsg)}`,
          );
          const targetConnection = connection ?? this.connection;
          if (targetConnection) {
            this.handleDisconnect(
              `Retry publish confirmation failed on ${queueName}`,
              targetConnection,
              channel,
            );
          }
          return;
        }

        if (this.isShuttingDown || this.channel !== channel) {
          this.logger.warn(
            `Retry message confirmed on ${queueName}, but original consumer channel closed before ACK; redelivery will be handled idempotently.`,
          );
          return;
        }

        channel.ack(msg);
        return;
      }

      this.logger.warn(`Dead-lettering message on ${queueName}: ${decision.reason}`);
      channel.nack(msg, false, false);
    } catch (error) {
      const msgText = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Failed to settle RabbitMQ delivery on ${queueName}: ${redactSensitiveText(msgText)}`,
      );
    }
  }

  private scheduleConnect(overrideDelayMs?: number): void {
    if (
      this.isShuttingDown ||
      this.reconnectTimer ||
      this.isConnecting ||
      this.channel
    ) {
      return;
    }

    const delayMs =
      overrideDelayMs ?? computeConsumerReconnectDelayMs(this.reconnectAttempt);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptReconnect();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async attemptReconnect(): Promise<void> {
    if (this.isShuttingDown || this.isConnecting || this.channel) {
      return;
    }

    try {
      await this.connectAndConsume();
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      const nextDelayMs = computeConsumerReconnectDelayMs(this.reconnectAttempt);
      this.reconnectAttempt += 1;
      if (!this.isShuttingDown) {
        this.logger.warn(
          `Audience RabbitMQ consumer connection failed (retrying in ${nextDelayMs}ms): ${redactSensitiveText(msg)}`,
        );
        this.scheduleConnect(nextDelayMs);
      }
    }
  }

  private handleDisconnect(
    reason: string,
    sourceConnection: ChannelModel,
    sourceChannel?: ConfirmChannel,
  ): void {
    const matchesChannel =
      sourceChannel !== undefined && this.channel === sourceChannel;
    const matchesConnection = this.connection === sourceConnection;

    if (sourceChannel) {
      this.rejectInFlightRetriesForChannel(
        sourceChannel,
        new Error(`RabbitMQ consumer channel unavailable: ${reason}`),
      );
    } else {
      this.rejectAllInFlightRetries(
        new Error(`RabbitMQ consumer connection unavailable: ${reason}`),
      );
    }

    if (sourceChannel && !matchesChannel && !matchesConnection) {
      return;
    }
    if (!sourceChannel && !matchesConnection) {
      return;
    }

    const channelToClose = matchesChannel ? this.channel : sourceChannel ?? null;
    const connectionToClose = matchesConnection ? this.connection : null;

    if (matchesChannel || matchesConnection) {
      this.channel = null;
      this.consumerTags = [];
    }
    if (matchesConnection) {
      this.connection = null;
    }

    if (channelToClose) {
      void channelToClose.close().catch(() => undefined);
    }
    if (connectionToClose) {
      void connectionToClose.close().catch(() => undefined);
    }

    if (!this.isShuttingDown) {
      const delayMs = computeConsumerReconnectDelayMs(this.reconnectAttempt);
      this.reconnectAttempt += 1;
      this.logger.warn(
        `Audience RabbitMQ consumer disconnected (${redactSensitiveText(reason)}); scheduling reconnect in ${delayMs}ms.`,
      );
      this.scheduleConnect(delayMs);
    }
  }

  private async connectAndConsume(): Promise<void> {
    if (this.isShuttingDown || this.isConnecting || this.channel) {
      return;
    }

    this.isConnecting = true;
    let connection: ChannelModel | null = null;
    let channel: ConfirmChannel | null = null;

    try {
      const rabbitMqUrl = this.configService.get('RABBITMQ_URL', { infer: true });
      connection = await connect(rabbitMqUrl, { timeout: 5_000 });

      if (this.isShuttingDown) {
        await connection.close().catch(() => undefined);
        return;
      }

      const activeConnection = connection;
      this.connection = activeConnection;

      activeConnection.on('error', (err) => {
        this.logger.warn(
          `RabbitMQ consumer connection error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
        );
      });
      activeConnection.on('close', () => {
        this.handleDisconnect('connection closed', activeConnection);
      });

      channel = await activeConnection.createConfirmChannel();
      if (this.isShuttingDown || this.connection !== activeConnection) {
        await channel.close().catch(() => undefined);
        await activeConnection.close().catch(() => undefined);
        return;
      }

      const activeChannel = channel;
      this.channel = activeChannel;

      activeChannel.on('error', (err) => {
        this.logger.warn(
          `RabbitMQ consumer channel error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
        );
      });
      activeChannel.on('close', () => {
        this.handleDisconnect('channel closed', activeConnection, activeChannel);
      });
      activeChannel.on('return', (returned: BrokerReturnedMessage) => {
        const replyCode = returned?.fields?.replyCode ?? 312;
        const replyText = returned?.fields?.replyText ?? 'NO_ROUTE';
        this.rejectInFlightRetriesForChannel(
          activeChannel,
          new Error(
            `RabbitMQ returned unroutable retry message (${replyCode} ${replyText})`,
          ),
        );
      });

      await activeChannel.prefetch(CONSUMER_PREFETCH);
      await this.assertAudienceTopology(activeChannel);

      if (this.isShuttingDown || this.channel !== activeChannel) {
        await activeChannel.close().catch(() => undefined);
        await activeConnection.close().catch(() => undefined);
        return;
      }

      const orderPaidConsumer = await activeChannel.consume(
        AUDIENCE_ORDER_PAID_QUEUE,
        async (msg) => {
          if (!msg) {
            this.handleDisconnect(
              `consumer cancelled on ${AUDIENCE_ORDER_PAID_QUEUE}`,
              activeConnection,
              activeChannel,
            );
            return;
          }
          try {
            const retryCount = readRetryCount(msg);
            const decision = await this.processOrderPaidMessage(
              msg.content,
              retryCount,
            );
            await this.applyDecision(
              activeChannel,
              AUDIENCE_ORDER_PAID_QUEUE,
              msg,
              decision,
              activeConnection,
            );
          } catch (error) {
            const msgText =
              error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Unhandled error processing ${AUDIENCE_ORDER_PAID_QUEUE} delivery: ${redactSensitiveText(msgText)}`,
            );
            this.handleDisconnect(
              `unhandled consumer error on ${AUDIENCE_ORDER_PAID_QUEUE}`,
              activeConnection,
              activeChannel,
            );
          }
        },
        { noAck: false },
      );

      const deliveryResultConsumer = await activeChannel.consume(
        AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE,
        async (msg) => {
          if (!msg) {
            this.handleDisconnect(
              `consumer cancelled on ${AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE}`,
              activeConnection,
              activeChannel,
            );
            return;
          }
          try {
            const retryCount = readRetryCount(msg);
            const decision = await this.processCampaignDeliveryResultMessage(
              msg.content,
              retryCount,
            );
            await this.applyDecision(
              activeChannel,
              AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE,
              msg,
              decision,
              activeConnection,
            );
          } catch (error) {
            const msgText =
              error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Unhandled error processing ${AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE} delivery: ${redactSensitiveText(msgText)}`,
            );
            this.handleDisconnect(
              `unhandled consumer error on ${AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE}`,
              activeConnection,
              activeChannel,
            );
          }
        },
        { noAck: false },
      );

      if (this.isShuttingDown || this.channel !== activeChannel) {
        await activeChannel.close().catch(() => undefined);
        await activeConnection.close().catch(() => undefined);
        return;
      }

      this.consumerTags = [
        orderPaidConsumer.consumerTag,
        deliveryResultConsumer.consumerTag,
      ];
      this.reconnectAttempt = 0;

      this.logger.log(
        `Audience RabbitMQ consumer attached to ${AUDIENCE_ORDER_PAID_QUEUE} and ${AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE}.`,
      );
    } catch (error) {
      if (channel && this.channel === channel) {
        this.channel = null;
      }
      if (connection && this.connection === connection) {
        this.connection = null;
      }
      this.consumerTags = [];

      if (channel) {
        this.rejectInFlightRetriesForChannel(
          channel,
          error instanceof Error
            ? error
            : new Error('RabbitMQ consumer setup failed'),
        );
        await channel.close().catch(() => undefined);
      }
      if (connection) {
        await connection.close().catch(() => undefined);
      }
      throw error;
    } finally {
      this.isConnecting = false;
    }
  }

  private rejectInFlightRetriesForChannel(
    channel: ConfirmChannel,
    error: Error,
  ): void {
    for (const [seq, entry] of this.inFlightRetries.entries()) {
      if (entry.channel !== channel) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightRetries.delete(seq);
    }
  }

  private rejectAllInFlightRetries(error: Error): void {
    for (const [seq, entry] of this.inFlightRetries.entries()) {
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightRetries.delete(seq);
    }
  }

  private async closeHandles(): Promise<void> {
    const channel = this.channel;
    const connection = this.connection;
    const tags = this.consumerTags;
    this.channel = null;
    this.connection = null;
    this.consumerTags = [];

    if (channel) {
      for (const tag of tags) {
        await channel.cancel(tag).catch(() => undefined);
      }
      await channel.close().catch(() => undefined);
    }
    if (connection) {
      await connection.close().catch(() => undefined);
    }
  }
}

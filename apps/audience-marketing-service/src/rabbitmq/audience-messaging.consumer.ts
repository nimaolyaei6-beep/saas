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
  type Channel,
  type ChannelModel,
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
export const CONSUMER_PREFETCH = 10;

export type MessageProcessingDecision =
  | { action: 'ACK' }
  | { action: 'DLQ'; reason: string }
  | { action: 'RETRY'; nextRetryCount: number; reason: string };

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
  private channel: Channel | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;

  constructor(
    private readonly configService: ConfigService<AppEnvConfig, true>,
    private readonly customersService: CustomersService,
    private readonly campaignsService: CampaignsService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test' && process.env.AUDIENCE_ENABLE_CONSUMER !== 'true') {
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
    await this.closeHandles();
  }

  /**
   * Asserts Audience-owned durable queues and DLQs bound to the shared saas.events
   * topic exchange. Never creates Notification queues or alters Ticketing's queue.
   */
  async assertAudienceTopology(channel: Channel): Promise<void> {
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

  private scheduleConnect(delayMs: number): void {
    if (this.isShuttingDown || this.reconnectTimer) {
      return;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectAndConsume().catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Audience RabbitMQ consumer connection failed (retrying in ${CONSUMER_RECONNECT_DELAY_MS}ms): ${redactSensitiveText(msg)}`,
        );
        this.scheduleConnect(CONSUMER_RECONNECT_DELAY_MS);
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async connectAndConsume(): Promise<void> {
    if (this.isShuttingDown) {
      return;
    }

    const rabbitMqUrl = this.configService.get('RABBITMQ_URL', { infer: true });
    const connection = await connect(rabbitMqUrl, { timeout: 5_000 });

    connection.on('error', (err) => {
      this.logger.warn(
        `RabbitMQ consumer connection error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
      );
    });
    connection.on('close', () => {
      if (this.connection === connection) {
        this.connection = null;
        this.channel = null;
      }
      if (!this.isShuttingDown) {
        this.scheduleConnect(CONSUMER_RECONNECT_DELAY_MS);
      }
    });

    try {
      const channel = await connection.createChannel();
      channel.on('error', (err) => {
        this.logger.warn(
          `RabbitMQ consumer channel error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
        );
      });

      await channel.prefetch(CONSUMER_PREFETCH);
      await this.assertAudienceTopology(channel);

      await channel.consume(
        AUDIENCE_ORDER_PAID_QUEUE,
        async (msg) => {
          if (!msg) {
            return;
          }
          const retryCount = readRetryCount(msg);
          const decision = await this.processOrderPaidMessage(msg.content, retryCount);
          this.applyDecision(channel, AUDIENCE_ORDER_PAID_QUEUE, msg, decision);
        },
        { noAck: false },
      );

      await channel.consume(
        AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE,
        async (msg) => {
          if (!msg) {
            return;
          }
          const retryCount = readRetryCount(msg);
          const decision = await this.processCampaignDeliveryResultMessage(
            msg.content,
            retryCount,
          );
          this.applyDecision(
            channel,
            AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE,
            msg,
            decision,
          );
        },
        { noAck: false },
      );

      this.connection = connection;
      this.channel = channel;
      this.logger.log(
        `Audience RabbitMQ consumer attached to ${AUDIENCE_ORDER_PAID_QUEUE} and ${AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE}.`,
      );
    } catch (error) {
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  private applyDecision(
    channel: Channel,
    queueName: string,
    msg: ConsumeMessage,
    decision: MessageProcessingDecision,
  ): void {
    try {
      if (decision.action === 'ACK') {
        channel.ack(msg);
        return;
      }

      if (decision.action === 'RETRY') {
        this.logger.warn(
          `Retrying message on ${queueName} (attempt ${decision.nextRetryCount}/${MAX_CONSUMER_RETRIES}): ${decision.reason}`,
        );
        const published = channel.sendToQueue(queueName, msg.content, {
          persistent: true,
          contentType: msg.properties.contentType ?? 'application/json',
          contentEncoding: msg.properties.contentEncoding ?? 'utf-8',
          messageId: msg.properties.messageId,
          type: msg.properties.type,
          timestamp: msg.properties.timestamp,
          headers: {
            ...(msg.properties.headers ?? {}),
            [RETRY_COUNT_HEADER]: decision.nextRetryCount,
          },
        });
        if (published) {
          channel.ack(msg);
        } else {
          // Broker buffer is full; requeue original safely instead of losing it.
          channel.nack(msg, false, true);
        }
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

  private async closeHandles(): Promise<void> {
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

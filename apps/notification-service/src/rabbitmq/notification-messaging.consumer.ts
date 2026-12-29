import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MESSAGE_TYPES,
  ROUTING_KEYS,
  SAAS_EVENTS_EXCHANGE,
  SAAS_EVENTS_EXCHANGE_TYPE,
  SERVICE_NAMES,
  campaignDeliveryResultMessageSchema,
  campaignMessageRequestedMessageSchema,
  orderPaidMessageSchema,
  type CampaignDeliveryResultMessage,
} from '@event-saas/messaging-contracts';
import {
  connect,
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
} from 'amqplib';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import { deriveCampaignDeliveryResultMessageId } from '../common/utils/uuidv5.util.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import {
  isSupportedNotificationChannel,
  NotificationIntegrityConflictError,
  UnsupportedNotificationChannelError,
} from '../notifications/notification-content.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { FinalDeliveryStatus } from '../notifications/sms-mock.adapter.js';

export const NOTIFICATION_DLX_EXCHANGE = 'notification.dlx' as const;
export const NOTIFICATION_ORDER_PAID_QUEUE =
  'notification.order.paid.v1.queue' as const;
export const NOTIFICATION_ORDER_PAID_DLQ =
  'notification.order.paid.v1.dlq' as const;
export const NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE =
  'notification.campaign.message-requested.v1.queue' as const;
export const NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_DLQ =
  'notification.campaign.message-requested.v1.dlq' as const;

export const MAX_CONSUMER_RETRIES = 3;
export const RETRY_COUNT_HEADER = 'x-notification-retry-count';
export const CONSUMER_RECONNECT_DELAY_MS = 5_000;
export const CONSUMER_RECONNECT_MAX_DELAY_MS = 60_000;
export const CONSUMER_CONFIRM_TIMEOUT_MS = 10_000;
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
  | {
      action: 'PUBLISH_RESULT_THEN_ACK';
      resultMessage: CampaignDeliveryResultMessage;
    }
  | { action: 'DLQ'; reason: string }
  | { action: 'RETRY'; nextRetryCount: number; reason: string };

export interface BuildCampaignDeliveryResultInput {
  tenantId: string;
  campaignId: string;
  recipientUserId: string;
  status: FinalDeliveryStatus;
  attemptedAt: Date;
  correlationId?: string;
  errorMessage?: string;
}

/**
 * Builds and validates a CampaignDeliveryResult v1 message using the shared
 * @event-saas/messaging-contracts schema and deterministic UUIDv5 messageId.
 */
export function buildCampaignDeliveryResultMessage(
  input: BuildCampaignDeliveryResultInput,
): CampaignDeliveryResultMessage {
  const attemptedAtIso = input.attemptedAt.toISOString();
  const messageId = deriveCampaignDeliveryResultMessageId(
    input.tenantId,
    input.campaignId,
    input.recipientUserId,
  );

  const normalizedError =
    input.status === 'FAILED' && input.errorMessage?.trim()
      ? input.errorMessage.trim().slice(0, 1000)
      : undefined;

  const candidate: CampaignDeliveryResultMessage = {
    messageId,
    messageType: MESSAGE_TYPES.CAMPAIGN_DELIVERY_RESULT,
    version: 1,
    occurredAt: attemptedAtIso,
    producer: SERVICE_NAMES.NOTIFICATION,
    ...(input.correlationId ? { correlationId: input.correlationId } : {}),
    tenantId: input.tenantId,
    data: {
      campaignId: input.campaignId,
      recipientUserId: input.recipientUserId,
      status: input.status,
      attemptedAt: attemptedAtIso,
      ...(normalizedError ? { errorMessage: normalizedError } : {}),
    },
  };

  return campaignDeliveryResultMessageSchema.parse(candidate) as CampaignDeliveryResultMessage;
}

interface BrokerReturnedMessage {
  fields?: {
    replyCode?: number;
    replyText?: string;
  };
  properties?: {
    messageId?: string;
  };
}

interface InFlightConfirm {
  channel: ConfirmChannel;
  messageId?: string;
  kind: 'RETRY' | 'RESULT';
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
export class NotificationMessagingConsumerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationMessagingConsumerService.name);
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private consumerTags: string[] = [];
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private isConnecting = false;
  private isShuttingDown = false;
  private cleanupPromise: Promise<void> | null = null;
  private nextConfirmSeq = 0;
  private readonly inFlightConfirms = new Map<number, InFlightConfirm>();

  constructor(
    private readonly configService: ConfigService<AppEnvConfig, true>,
    private readonly notificationsService: NotificationsService,
  ) {}

  onModuleInit(): void {
    if (
      process.env.NODE_ENV === 'test' &&
      process.env.NOTIFICATION_ENABLE_CONSUMER !== 'true'
    ) {
      return;
    }
    this.scheduleConnect(0);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.cleanupPromise) {
      return this.cleanupPromise;
    }
    this.isShuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectAllInFlightConfirms(
      new Error('Notification RabbitMQ consumer shutting down'),
    );
    this.cleanupPromise = this.closeHandles();
    await this.cleanupPromise;
  }

  /**
   * Asserts Notification-owned durable queues, DLX, and DLQs bound to saas.events.
   * Never creates or alters queues or DLXs owned by Ticketing or Audience.
   */
  async assertNotificationTopology(channel: ConfirmChannel): Promise<void> {
    await channel.assertExchange(SAAS_EVENTS_EXCHANGE, SAAS_EVENTS_EXCHANGE_TYPE, {
      durable: true,
    });
    await channel.assertExchange(NOTIFICATION_DLX_EXCHANGE, 'direct', {
      durable: true,
    });

    // OrderPaid v1 consumer queue + DLQ
    await channel.assertQueue(NOTIFICATION_ORDER_PAID_DLQ, { durable: true });
    await channel.bindQueue(
      NOTIFICATION_ORDER_PAID_DLQ,
      NOTIFICATION_DLX_EXCHANGE,
      NOTIFICATION_ORDER_PAID_QUEUE,
    );
    await channel.assertQueue(NOTIFICATION_ORDER_PAID_QUEUE, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': NOTIFICATION_DLX_EXCHANGE,
        'x-dead-letter-routing-key': NOTIFICATION_ORDER_PAID_QUEUE,
      },
    });
    await channel.bindQueue(
      NOTIFICATION_ORDER_PAID_QUEUE,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.ORDER_PAID_V1,
    );

    // CampaignMessageRequested v1 consumer queue + DLQ
    await channel.assertQueue(NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_DLQ, {
      durable: true,
    });
    await channel.bindQueue(
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_DLQ,
      NOTIFICATION_DLX_EXCHANGE,
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
    );
    await channel.assertQueue(NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': NOTIFICATION_DLX_EXCHANGE,
        'x-dead-letter-routing-key': NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
      },
    });
    await channel.bindQueue(
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.CAMPAIGN_MESSAGE_REQUESTED_V1,
    );
  }

  /**
   * Decision handler for OrderPaid v1 messages.
   * OrderPaid never publishes CampaignDeliveryResult.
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
        reason: `OrderPaid schema validation failed: ${validated.error.issues
          .map((i) => i.message)
          .join('; ')
          .slice(0, 300)}`,
      };
    }

    const envelope = validated.data;
    try {
      const outcome = await this.notificationsService.recordOrderPaidNotification({
        tenantId: envelope.tenantId,
        orderId: envelope.data.orderId,
        userId: envelope.data.userId,
        eventTitle: envelope.data.eventTitle,
        amount: envelope.data.amount,
        paidAt: envelope.data.paidAt,
      });

      this.logger.log(
        JSON.stringify({
          service: SERVICE_NAMES.NOTIFICATION,
          queue: NOTIFICATION_ORDER_PAID_QUEUE,
          messageType: MESSAGE_TYPES.ORDER_PAID,
          messageId: envelope.messageId,
          orderId: envelope.data.orderId,
          notificationId: outcome.notificationId,
          duplicate: outcome.isDuplicate,
          retryCount,
        }),
      );

      return { action: 'ACK' };
    } catch (error) {
      if (error instanceof NotificationIntegrityConflictError) {
        return {
          action: 'DLQ',
          reason: `OrderPaid integrity conflict: ${redactSensitiveText(error.message).slice(0, 300)}`,
        };
      }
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
   * Decision handler for CampaignMessageRequested v1 messages.
   * Supports strictly IN_APP and SMS_MOCK. Legacy channels (EMAIL/SMS/PUSH) are
   * rejected to DLQ. A valid simulated SMS_MOCK FAILED outcome is NOT a DLQ condition;
   * it publishes CampaignDeliveryResult with status FAILED and ACKs after confirmation.
   */
  async processCampaignMessageRequestedMessage(
    rawBuffer: Buffer,
    retryCount = 0,
  ): Promise<MessageProcessingDecision> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBuffer.toString('utf8'));
    } catch {
      return { action: 'DLQ', reason: 'Malformed JSON payload' };
    }

    const validated = campaignMessageRequestedMessageSchema.safeParse(parsedJson);
    if (!validated.success) {
      return {
        action: 'DLQ',
        reason: `CampaignMessageRequested schema validation failed: ${validated.error.issues
          .map((i) => i.message)
          .join('; ')
          .slice(0, 300)}`,
      };
    }

    const envelope = validated.data;
    if (!isSupportedNotificationChannel(envelope.data.channel)) {
      return {
        action: 'DLQ',
        reason: `Unsupported channel "${envelope.data.channel}"; Notification supports only IN_APP and SMS_MOCK`,
      };
    }

    try {
      const outcome =
        await this.notificationsService.processCampaignMessageNotification({
          tenantId: envelope.tenantId,
          campaignId: envelope.data.campaignId,
          recipientUserId: envelope.data.recipientUserId,
          channel: envelope.data.channel,
          title: envelope.data.title,
          message: envelope.data.message,
        });

      const resultMessage = buildCampaignDeliveryResultMessage({
        tenantId: envelope.tenantId,
        campaignId: envelope.data.campaignId,
        recipientUserId: envelope.data.recipientUserId,
        status: outcome.finalStatus,
        attemptedAt: outcome.attemptedAt,
        correlationId: envelope.correlationId,
        errorMessage: outcome.errorMessage,
      });

      this.logger.log(
        JSON.stringify({
          service: SERVICE_NAMES.NOTIFICATION,
          queue: NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
          messageType: MESSAGE_TYPES.CAMPAIGN_MESSAGE_REQUESTED,
          messageId: envelope.messageId,
          campaignId: envelope.data.campaignId,
          notificationId: outcome.notificationId,
          resultMessageId: resultMessage.messageId,
          finalStatus: outcome.finalStatus,
          duplicate: outcome.isDuplicate,
          retryCount,
        }),
      );

      return { action: 'PUBLISH_RESULT_THEN_ACK', resultMessage };
    } catch (error) {
      if (
        error instanceof UnsupportedNotificationChannelError ||
        error instanceof NotificationIntegrityConflictError
      ) {
        return {
          action: 'DLQ',
          reason: `CampaignMessageRequested permanent error: ${redactSensitiveText(error.message).slice(0, 300)}`,
        };
      }
      const sanitized = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
      ).slice(0, 300);
      if (retryCount >= MAX_CONSUMER_RETRIES) {
        return {
          action: 'DLQ',
          reason: `CampaignMessageRequested processing exhausted retries (${MAX_CONSUMER_RETRIES}): ${sanitized}`,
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
   * Publishes a CampaignDeliveryResult v1 message to saas.events with ConfirmChannel,
   * persistent=true, mandatory=true, and bounded confirm timeout. Rejects on NACK,
   * basic.return, channel error/close, or timeout.
   */
  publishCampaignDeliveryResultWithConfirm(
    channel: ConfirmChannel,
    resultMessage: CampaignDeliveryResultMessage,
    confirmTimeoutMs = CONSUMER_CONFIRM_TIMEOUT_MS,
  ): Promise<void> {
    const body = Buffer.from(JSON.stringify(resultMessage), 'utf8');
    const timestampSeconds = Math.floor(
      new Date(resultMessage.occurredAt).getTime() / 1000,
    );

    return this.publishWithConfirmInternal(
      channel,
      'RESULT',
      resultMessage.messageId,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.CAMPAIGN_DELIVERY_RESULT_V1,
      body,
      {
        persistent: true,
        mandatory: true,
        contentType: 'application/json',
        contentEncoding: 'utf-8',
        messageId: resultMessage.messageId,
        correlationId: resultMessage.correlationId,
        type: MESSAGE_TYPES.CAMPAIGN_DELIVERY_RESULT,
        timestamp: Number.isFinite(timestampSeconds) ? timestampSeconds : undefined,
      },
      confirmTimeoutMs,
    );
  }

  /**
   * Publishes a retry message durably to the original queue on the ConfirmChannel
   * with persistent=true and mandatory=true, preserving original content and headers
   * while incrementing only x-notification-retry-count.
   */
  publishRetryWithConfirm(
    channel: ConfirmChannel,
    queueName: string,
    msg: ConsumeMessage,
    nextRetryCount: number,
    confirmTimeoutMs = CONSUMER_CONFIRM_TIMEOUT_MS,
  ): Promise<void> {
    return this.publishWithConfirmInternal(
      channel,
      'RETRY',
      msg.properties.messageId,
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
      confirmTimeoutMs,
    );
  }

  private publishWithConfirmInternal(
    channel: ConfirmChannel,
    kind: 'RETRY' | 'RESULT',
    messageId: string | undefined,
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: Parameters<ConfirmChannel['publish']>[3],
    confirmTimeoutMs: number,
  ): Promise<void> {
    const seq = ++this.nextConfirmSeq;

    return new Promise<void>((resolve, reject) => {
      const label =
        kind === 'RESULT'
          ? `CampaignDeliveryResult (${routingKey})`
          : `retry (${routingKey})`;

      const timer = setTimeout(() => {
        const pending = this.inFlightConfirms.get(seq);
        if (pending && !pending.settled) {
          pending.settled = true;
          this.inFlightConfirms.delete(seq);
          reject(
            new Error(
              `Timed out waiting for RabbitMQ confirm (${confirmTimeoutMs}ms) for ${label}`,
            ),
          );
        }
      }, confirmTimeoutMs);
      timer.unref?.();

      const entry: InFlightConfirm = {
        channel,
        messageId,
        kind,
        settled: false,
        timer,
        resolve,
        reject,
      };
      this.inFlightConfirms.set(seq, entry);

      try {
        channel.publish(exchange, routingKey, content, options, (err) => {
          if (entry.settled) {
            return;
          }
          entry.settled = true;
          clearTimeout(entry.timer);
          this.inFlightConfirms.delete(seq);

          if (err) {
            entry.reject(
              err instanceof Error
                ? err
                : new Error(`RabbitMQ broker NACKed ${label}`),
            );
            return;
          }

          entry.resolve();
        });
      } catch (syncError) {
        if (!entry.settled) {
          entry.settled = true;
          clearTimeout(entry.timer);
          this.inFlightConfirms.delete(seq);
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
   * Settles a consumed delivery strictly according to reliability rules:
   * - ACK: Only after DB work committed.
   * - PUBLISH_RESULT_THEN_ACK: Publishes CampaignDeliveryResult via ConfirmChannel
   *   and ACKs ONLY after broker confirmation without basic.return. On publish failure,
   *   leaves original message unacknowledged and recycles the channel for safe recovery.
   * - RETRY: Republishes unchanged content with incremented x-notification-retry-count
   *   and ACKs original ONLY after broker confirmation. On retry publish failure, leaves
   *   original unacknowledged and recycles the channel.
   * - DLQ: NACK(requeue=false) -> notification.dlx -> Notification DLQ.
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

      if (decision.action === 'PUBLISH_RESULT_THEN_ACK') {
        try {
          await this.publishCampaignDeliveryResultWithConfirm(
            channel,
            decision.resultMessage,
          );
        } catch (publishError) {
          const publishMsg =
            publishError instanceof Error
              ? publishError.message
              : String(publishError);
          this.logger.error(
            JSON.stringify({
              service: SERVICE_NAMES.NOTIFICATION,
              queue: queueName,
              messageType: MESSAGE_TYPES.CAMPAIGN_DELIVERY_RESULT,
              messageId: decision.resultMessage.messageId,
              errorCategory: 'RESULT_PUBLISH_FAILED',
              error: redactSensitiveText(publishMsg).slice(0, 300),
            }),
          );
          const targetConnection = connection ?? this.connection;
          if (targetConnection) {
            this.handleDisconnect(
              `CampaignDeliveryResult publish failed on ${queueName}`,
              targetConnection,
              channel,
            );
          }
          return;
        }

        if (this.isShuttingDown || this.channel !== channel) {
          this.logger.warn(
            `CampaignDeliveryResult confirmed on ${queueName}, but consumer channel closed before ACK; redelivery will recover idempotently.`,
          );
          return;
        }

        channel.ack(msg);
        return;
      }

      if (decision.action === 'RETRY') {
        this.logger.warn(
          JSON.stringify({
            service: SERVICE_NAMES.NOTIFICATION,
            queue: queueName,
            messageId: msg.properties.messageId ?? null,
            errorCategory: 'CONSUMER_RETRY',
            retryCount: decision.nextRetryCount,
            maxRetries: MAX_CONSUMER_RETRIES,
            reason: decision.reason,
          }),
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
            `Confirmed retry publish failed on ${queueName}; leaving original unacknowledged and recycling channel: ${redactSensitiveText(retryMsg)}`,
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
            `Retry confirmed on ${queueName}, but consumer channel closed before ACK; redelivery will be handled idempotently.`,
          );
          return;
        }

        channel.ack(msg);
        return;
      }

      this.logger.warn(
        JSON.stringify({
          service: SERVICE_NAMES.NOTIFICATION,
          queue: queueName,
          messageId: msg.properties.messageId ?? null,
          errorCategory: 'DEAD_LETTERED',
          reason: decision.reason,
        }),
      );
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
          `Notification RabbitMQ consumer connection failed (retrying in ${nextDelayMs}ms): ${redactSensitiveText(msg)}`,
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
      this.rejectInFlightConfirmsForChannel(
        sourceChannel,
        new Error(`RabbitMQ consumer channel unavailable: ${reason}`),
      );
    } else {
      this.rejectAllInFlightConfirms(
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
        `Notification RabbitMQ consumer disconnected (${redactSensitiveText(reason)}); scheduling reconnect in ${delayMs}ms.`,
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
      this.attachChannelReturnListener(activeChannel);

      await activeChannel.prefetch(CONSUMER_PREFETCH);
      await this.assertNotificationTopology(activeChannel);

      if (this.isShuttingDown || this.channel !== activeChannel) {
        await activeChannel.close().catch(() => undefined);
        await activeConnection.close().catch(() => undefined);
        return;
      }

      const orderPaidConsumer = await activeChannel.consume(
        NOTIFICATION_ORDER_PAID_QUEUE,
        async (msg) => {
          if (!msg) {
            this.handleDisconnect(
              `consumer cancelled on ${NOTIFICATION_ORDER_PAID_QUEUE}`,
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
              NOTIFICATION_ORDER_PAID_QUEUE,
              msg,
              decision,
              activeConnection,
            );
          } catch (error) {
            const msgText =
              error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Unhandled error processing ${NOTIFICATION_ORDER_PAID_QUEUE} delivery: ${redactSensitiveText(msgText)}`,
            );
            this.handleDisconnect(
              `unhandled consumer error on ${NOTIFICATION_ORDER_PAID_QUEUE}`,
              activeConnection,
              activeChannel,
            );
          }
        },
        { noAck: false },
      );

      const campaignConsumer = await activeChannel.consume(
        NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
        async (msg) => {
          if (!msg) {
            this.handleDisconnect(
              `consumer cancelled on ${NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE}`,
              activeConnection,
              activeChannel,
            );
            return;
          }
          try {
            const retryCount = readRetryCount(msg);
            const decision = await this.processCampaignMessageRequestedMessage(
              msg.content,
              retryCount,
            );
            await this.applyDecision(
              activeChannel,
              NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
              msg,
              decision,
              activeConnection,
            );
          } catch (error) {
            const msgText =
              error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Unhandled error processing ${NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE} delivery: ${redactSensitiveText(msgText)}`,
            );
            this.handleDisconnect(
              `unhandled consumer error on ${NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE}`,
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
        campaignConsumer.consumerTag,
      ];
      // Reset backoff ONLY after both consumers are registered successfully.
      this.reconnectAttempt = 0;

      this.logger.log(
        `Notification RabbitMQ consumer attached to ${NOTIFICATION_ORDER_PAID_QUEUE} and ${NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE}.`,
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
        this.rejectInFlightConfirmsForChannel(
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

  attachChannelReturnListener(channel: ConfirmChannel): void {
    channel.on('return', (returned: BrokerReturnedMessage) => {
      const replyCode = returned?.fields?.replyCode ?? 312;
      const replyText = returned?.fields?.replyText ?? 'NO_ROUTE';
      const returnedMessageId = returned?.properties?.messageId;
      this.handleReturnedMessage(
        channel,
        returnedMessageId,
        new Error(`RabbitMQ returned unroutable message (${replyCode} ${replyText})`),
      );
    });
  }

  private handleReturnedMessage(
    channel: ConfirmChannel,
    messageId: string | undefined,
    error: Error,
  ): void {
    if (!messageId) {
      this.rejectInFlightConfirmsForChannel(channel, error);
      return;
    }

    let matched = false;
    for (const [seq, entry] of this.inFlightConfirms.entries()) {
      if (entry.channel !== channel || entry.messageId !== messageId) {
        continue;
      }
      matched = true;
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightConfirms.delete(seq);
    }

    if (!matched) {
      this.rejectInFlightConfirmsForChannel(channel, error);
    }
  }

  private rejectInFlightConfirmsForChannel(
    channel: ConfirmChannel,
    error: Error,
  ): void {
    for (const [seq, entry] of this.inFlightConfirms.entries()) {
      if (entry.channel !== channel) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightConfirms.delete(seq);
    }
  }

  private rejectAllInFlightConfirms(error: Error): void {
    for (const [seq, entry] of this.inFlightConfirms.entries()) {
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightConfirms.delete(seq);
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

import { EventEmitter } from 'node:events';
import { describe, expect, it, jest } from '@jest/globals';
import {
  MESSAGE_TYPES,
  ROUTING_KEYS,
  SAAS_EVENTS_EXCHANGE,
  SERVICE_NAMES,
  campaignDeliveryResultMessageSchema,
} from '@event-saas/messaging-contracts';
import type { ConfigService } from '@nestjs/config';
import type { ChannelModel, ConfirmChannel, ConsumeMessage } from 'amqplib';
import {
  deriveCampaignDeliveryResultMessageId,
  deriveCampaignNotificationId,
  deriveOrderPaidNotificationId,
} from '../../src/common/utils/uuidv5.util.js';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import {
  NotificationIntegrityConflictError,
  NotificationRecoveryAnomalyError,
} from '../../src/notifications/notification-content.util.js';
import type { NotificationsService } from '../../src/notifications/notifications.service.js';
import {
  buildCampaignDeliveryResultMessage,
  computeConsumerReconnectDelayMs,
  CONSUMER_RECONNECT_MAX_DELAY_MS,
  MAX_CONSUMER_RETRIES,
  NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_DLQ,
  NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
  NOTIFICATION_DLX_EXCHANGE,
  NOTIFICATION_ORDER_PAID_DLQ,
  NOTIFICATION_ORDER_PAID_QUEUE,
  NotificationMessagingConsumerService,
  RETRY_COUNT_HEADER,
} from '../../src/rabbitmq/notification-messaging.consumer.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const MSG_ID = '22222222-2222-4222-8222-222222222222';
const USER_1 = '33333333-3333-4333-8333-333333333333';
const ORDER_1 = '44444444-4444-4444-8444-444444444444';
const SESSION_1 = '55555555-5555-4555-8555-555555555555';
const EVENT_1 = '66666666-6666-4666-8666-666666666666';
const CAMPAIGN_1 = '77777777-7777-4777-8777-777777777777';

function makeOrderPaidEnvelope(overrides: Record<string, unknown> = {}) {
  return {
    messageId: MSG_ID,
    messageType: MESSAGE_TYPES.ORDER_PAID,
    version: 1,
    occurredAt: '2026-12-28T12:00:00Z',
    producer: SERVICE_NAMES.TICKETING,
    correlationId: 'corr-order-1',
    tenantId: TENANT_A,
    data: {
      orderId: ORDER_1,
      userId: USER_1,
      sessionId: SESSION_1,
      eventId: EVENT_1,
      eventTitle: 'Symphony Evening',
      eventCategory: 'CONCERT',
      amount: '9223372036854775807',
      paidAt: '2026-12-28T12:00:00Z',
    },
    ...overrides,
  };
}

function makeCampaignEnvelope(overrides: Record<string, unknown> = {}) {
  return {
    messageId: MSG_ID,
    messageType: MESSAGE_TYPES.CAMPAIGN_MESSAGE_REQUESTED,
    version: 1,
    occurredAt: '2026-12-28T12:05:00Z',
    producer: SERVICE_NAMES.AUDIENCE,
    correlationId: 'corr-campaign-1',
    tenantId: TENANT_A,
    data: {
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      channel: 'SMS_MOCK',
      title: 'Show reminder',
      message: 'Starts at 20:00',
    },
    ...overrides,
  };
}

function makeMockChannel() {
  const emitter = new EventEmitter();
  const channel = Object.assign(emitter, {
    assertExchange: jest.fn(async () => ({})),
    assertQueue: jest.fn(async () => ({})),
    bindQueue: jest.fn(async () => ({})),
    publish: jest.fn(
      (
        _exchange: string,
        _routingKey: string,
        _content: Buffer,
        _options: Record<string, unknown>,
        cb?: (err: Error | null) => void,
      ) => {
        cb?.(null);
        return true;
      },
    ),
    ack: jest.fn(),
    nack: jest.fn(),
    cancel: jest.fn(async () => ({})),
    close: jest.fn(async () => undefined),
  });
  return channel as unknown as ConfirmChannel & EventEmitter & {
    assertExchange: jest.MockedFunction<ConfirmChannel['assertExchange']>;
    assertQueue: jest.MockedFunction<ConfirmChannel['assertQueue']>;
    bindQueue: jest.MockedFunction<ConfirmChannel['bindQueue']>;
    publish: jest.MockedFunction<
      (
        exchange: string,
        routingKey: string,
        content: Buffer,
        options?: Record<string, unknown>,
        cb?: (err: Error | null) => void,
      ) => boolean
    >;
    ack: jest.Mock;
    nack: jest.Mock;
    cancel: jest.Mock;
    close: jest.Mock;
  };
}

function makeConsumeMessage(content: Buffer, headers: Record<string, unknown> = {}): ConsumeMessage {
  return {
    content,
    fields: {
      deliveryTag: 1,
      redelivered: false,
      exchange: SAAS_EVENTS_EXCHANGE,
      routingKey: ROUTING_KEYS.CAMPAIGN_MESSAGE_REQUESTED_V1,
      consumerTag: 'ctag-test',
    },
    properties: {
      contentType: 'application/json',
      contentEncoding: 'utf-8',
      headers,
      deliveryMode: 2,
      priority: 0,
      correlationId: 'corr-campaign-1',
      replyTo: undefined,
      expiration: undefined,
      messageId: MSG_ID,
      timestamp: 1735387500,
      type: MESSAGE_TYPES.CAMPAIGN_MESSAGE_REQUESTED,
      userId: undefined,
      appId: undefined,
      clusterId: undefined,
    },
  };
}

function createConsumer(notificationsService: Partial<NotificationsService>) {
  const config = {
    get: () => 'amqp://user:pass@localhost:5672',
  } as unknown as ConfigService<AppEnvConfig, true>;
  return new NotificationMessagingConsumerService(
    config,
    notificationsService as NotificationsService,
  );
}

describe('buildCampaignDeliveryResultMessage', () => {
  it('reuses shared contract schema, deterministic messageId, persisted attemptedAt, and SUCCESS/FAILED only', () => {
    const persistedTime = new Date('2026-12-28T12:10:00.123Z');
    const msg = buildCampaignDeliveryResultMessage({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'FAILED',
      attemptedAt: persistedTime,
      correlationId: 'corr-123',
      errorMessage: 'Mock SMS simulated failure on attempt 3 of 3.',
    });

    expect(() => campaignDeliveryResultMessageSchema.parse(msg)).not.toThrow();
    expect(msg.messageId).toBe(
      deriveCampaignDeliveryResultMessageId(TENANT_A, CAMPAIGN_1, USER_1),
    );
    expect(msg.producer).toBe(SERVICE_NAMES.NOTIFICATION);
    expect(msg.tenantId).toBe(TENANT_A);
    expect(msg.correlationId).toBe('corr-123');
    expect(msg.occurredAt).toBe('2026-12-28T12:10:00.123Z');
    expect(msg.data.attemptedAt).toBe('2026-12-28T12:10:00.123Z');
    expect(msg.data.status).toBe('FAILED');
    expect('tenantId' in msg.data).toBe(false);
    expect(msg.data.errorMessage).toBe('Mock SMS simulated failure on attempt 3 of 3.');
  });
});

describe('NotificationMessagingConsumerService topology & decisions', () => {
  it('asserts strictly Notification-owned exchanges, queues, and DLQs', async () => {
    const consumer = createConsumer({});
    const channel = makeMockChannel();

    await consumer.assertNotificationTopology(channel);

    const exchanges = channel.assertExchange.mock.calls.map((c) => c[0]);
    expect(exchanges).toEqual([SAAS_EVENTS_EXCHANGE, NOTIFICATION_DLX_EXCHANGE]);

    const queues = channel.assertQueue.mock.calls.map((c) => c[0]);
    expect(queues).toEqual([
      NOTIFICATION_ORDER_PAID_DLQ,
      NOTIFICATION_ORDER_PAID_QUEUE,
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_DLQ,
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
    ]);

    expect(channel.bindQueue).toHaveBeenCalledWith(
      NOTIFICATION_ORDER_PAID_QUEUE,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.ORDER_PAID_V1,
    );
    expect(channel.bindQueue).toHaveBeenCalledWith(
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.CAMPAIGN_MESSAGE_REQUESTED_V1,
    );
  });

  it('processes valid OrderPaid v1 and preserves amount as string without publishing CampaignDeliveryResult', async () => {
    const recordOrderPaidNotification = jest.fn<
      NotificationsService['recordOrderPaidNotification']
    >(async () => ({
      notificationId: deriveOrderPaidNotificationId(TENANT_A, ORDER_1),
      isDuplicate: false,
      status: 'SUCCESS' as const,
    }));
    const consumer = createConsumer({ recordOrderPaidNotification });

    const decision = await consumer.processOrderPaidMessage(
      Buffer.from(JSON.stringify(makeOrderPaidEnvelope())),
    );
    expect(decision).toEqual({ action: 'ACK' });
    expect(recordOrderPaidNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_A,
        orderId: ORDER_1,
        amount: '9223372036854775807',
      }),
    );
  });

  it('sends malformed JSON, bad version, unsupported channel, and integrity conflicts directly to DLQ', async () => {
    const recordOrderPaidNotification = jest.fn<
      NotificationsService['recordOrderPaidNotification']
    >(async () => {
      throw new NotificationIntegrityConflictError('payload mismatch');
    });
    const consumer = createConsumer({ recordOrderPaidNotification });

    expect(
      (await consumer.processOrderPaidMessage(Buffer.from('{bad'))).action,
    ).toBe('DLQ');
    expect(
      (
        await consumer.processOrderPaidMessage(
          Buffer.from(JSON.stringify(makeOrderPaidEnvelope({ version: 2 }))),
        )
      ).action,
    ).toBe('DLQ');
    expect(
      (
        await consumer.processOrderPaidMessage(
          Buffer.from(JSON.stringify(makeOrderPaidEnvelope())),
        )
      ).action,
    ).toBe('DLQ');

    for (const legacyChannel of ['EMAIL', 'SMS', 'PUSH']) {
      const payload = makeCampaignEnvelope({
        data: {
          campaignId: CAMPAIGN_1,
          recipientUserId: USER_1,
          channel: legacyChannel,
          title: 'Hi',
          message: 'Legacy',
        },
      });
      const res = await consumer.processCampaignMessageRequestedMessage(
        Buffer.from(JSON.stringify(payload)),
      );
      expect(res.action).toBe('DLQ');
    }
  });

  it('treats SMS_MOCK final FAILED as valid business outcome (PUBLISH_RESULT_THEN_ACK, not DLQ)', async () => {
    const persistedTime = new Date('2026-12-28T12:15:00.000Z');
    const processCampaignMessageNotification = jest.fn(async () => ({
      notificationId: deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1),
      isDuplicate: false,
      finalStatus: 'FAILED' as const,
      attemptedAt: persistedTime,
      errorMessage: 'Mock SMS simulated failure on attempt 3 of 3.',
    }));
    const consumer = createConsumer({ processCampaignMessageNotification });

    const decision = await consumer.processCampaignMessageRequestedMessage(
      Buffer.from(JSON.stringify(makeCampaignEnvelope())),
    );
    expect(decision.action).toBe('PUBLISH_RESULT_THEN_ACK');
    if (decision.action === 'PUBLISH_RESULT_THEN_ACK') {
      expect(decision.resultMessage.data.status).toBe('FAILED');
      expect(decision.resultMessage.data.attemptedAt).toBe(
        persistedTime.toISOString(),
      );
      expect(decision.resultMessage.messageId).toBe(
        deriveCampaignDeliveryResultMessageId(TENANT_A, CAMPAIGN_1, USER_1),
      );
    }
  });

  it('retries transient errors up to MAX_CONSUMER_RETRIES and dead-letters after exhaustion', async () => {
    const processCampaignMessageNotification = jest.fn(async () => {
      throw new NotificationRecoveryAnomalyError('incomplete PENDING state');
    });
    const consumer = createConsumer({ processCampaignMessageNotification });

    const buf = Buffer.from(JSON.stringify(makeCampaignEnvelope()));
    expect(
      await consumer.processCampaignMessageRequestedMessage(buf, 0),
    ).toMatchObject({ action: 'RETRY', nextRetryCount: 1 });
    expect(
      await consumer.processCampaignMessageRequestedMessage(
        buf,
        MAX_CONSUMER_RETRIES,
      ),
    ).toMatchObject({ action: 'DLQ' });
  });
});

describe('NotificationMessagingConsumerService ConfirmChannel settlement & lifecycle', () => {
  it('publishes CampaignDeliveryResult persistently & mandatorily and ACKs only after confirm', async () => {
    const consumer = createConsumer({});
    const channel = makeMockChannel();
    const internal = consumer as unknown as { channel: ConfirmChannel | null };
    internal.channel = channel;

    const msg = makeConsumeMessage(Buffer.from(JSON.stringify(makeCampaignEnvelope())));
    const resultMessage = buildCampaignDeliveryResultMessage({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'SUCCESS',
      attemptedAt: new Date('2026-12-28T12:20:00.000Z'),
      correlationId: 'corr-campaign-1',
    });

    await consumer.applyDecision(
      channel,
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
      msg,
      { action: 'PUBLISH_RESULT_THEN_ACK', resultMessage },
    );

    expect(channel.publish).toHaveBeenCalledWith(
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.CAMPAIGN_DELIVERY_RESULT_V1,
      expect.any(Buffer),
      expect.objectContaining({
        persistent: true,
        mandatory: true,
        messageId: resultMessage.messageId,
        correlationId: 'corr-campaign-1',
        type: MESSAGE_TYPES.CAMPAIGN_DELIVERY_RESULT,
      }),
      expect.any(Function),
    );
    expect(channel.ack).toHaveBeenCalledWith(msg);
  });

  it('leaves original message unacked and recycles channel on publish NACK, basic.return, or timeout', async () => {
    const scenarios: Array<'nack' | 'return' | 'timeout'> = [
      'nack',
      'return',
      'timeout',
    ];

    for (const scenario of scenarios) {
      const consumer = createConsumer({});
      const channel = makeMockChannel();
      consumer.attachChannelReturnListener(channel);
      const connection = {
        close: jest.fn(async () => undefined),
      } as unknown as ChannelModel;
      const internal = consumer as unknown as {
        channel: ConfirmChannel | null;
        connection: ChannelModel | null;
      };
      internal.channel = channel;
      internal.connection = connection;

      const resultMessage = buildCampaignDeliveryResultMessage({
        tenantId: TENANT_A,
        campaignId: CAMPAIGN_1,
        recipientUserId: USER_1,
        status: 'SUCCESS',
        attemptedAt: new Date('2026-12-28T12:20:00.000Z'),
      });

      channel.publish.mockImplementation(
        (
          _ex: string,
          _rk: string,
          _body: Buffer,
          _opts?: Record<string, unknown>,
          cb?: (err: Error | null) => void,
        ) => {
          if (scenario === 'nack') {
            cb?.(new Error('broker NACK'));
          } else if (scenario === 'return') {
            setImmediate(() => {
              channel.emit('return', {
                fields: { replyCode: 312, replyText: 'NO_ROUTE' },
                properties: { messageId: resultMessage.messageId },
              });
              cb?.(null);
            });
          }
          return true;
        },
      );

      if (scenario === 'timeout') {
        await expect(
          consumer.publishCampaignDeliveryResultWithConfirm(
            channel,
            resultMessage,
            25,
          ),
        ).rejects.toThrow(/Timed out/);
        await consumer.onModuleDestroy();
        continue;
      }

      const msg = makeConsumeMessage(Buffer.from('{}'));
      await consumer.applyDecision(
        channel,
        NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
        msg,
        { action: 'PUBLISH_RESULT_THEN_ACK', resultMessage },
        connection,
      );

      expect(channel.ack).not.toHaveBeenCalled();
      expect(channel.nack).not.toHaveBeenCalled();
      expect(channel.close).toHaveBeenCalled();
      await consumer.onModuleDestroy();
    }
  });

  it('republishes retries preserving metadata and incrementing only x-notification-retry-count', async () => {
    const consumer = createConsumer({});
    const channel = makeMockChannel();
    const internal = consumer as unknown as { channel: ConfirmChannel | null };
    internal.channel = channel;

    const raw = Buffer.from(JSON.stringify(makeCampaignEnvelope()));
    const msg = makeConsumeMessage(raw, {
      'x-custom': 'keep-me',
      [RETRY_COUNT_HEADER]: 1,
    });

    await consumer.applyDecision(
      channel,
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
      msg,
      { action: 'RETRY', nextRetryCount: 2, reason: 'db timeout' },
    );

    expect(channel.publish).toHaveBeenCalledWith(
      '',
      NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
      raw,
      expect.objectContaining({
        persistent: true,
        mandatory: true,
        messageId: MSG_ID,
        correlationId: 'corr-campaign-1',
        headers: {
          'x-custom': 'keep-me',
          [RETRY_COUNT_HEADER]: 2,
        },
      }),
      expect.any(Function),
    );
    expect(channel.ack).toHaveBeenCalledWith(msg);
  });

  it('bounds exponential reconnect backoff between 5s and 60s and cleans up idempotently on shutdown', async () => {
    expect(computeConsumerReconnectDelayMs(0)).toBe(5_000);
    expect(computeConsumerReconnectDelayMs(1)).toBe(10_000);
    expect(computeConsumerReconnectDelayMs(2)).toBe(20_000);
    expect(computeConsumerReconnectDelayMs(3)).toBe(40_000);
    expect(computeConsumerReconnectDelayMs(4)).toBe(CONSUMER_RECONNECT_MAX_DELAY_MS);
    expect(computeConsumerReconnectDelayMs(20)).toBe(CONSUMER_RECONNECT_MAX_DELAY_MS);

    const consumer = createConsumer({});
    const channel = makeMockChannel();
    const connection = {
      close: jest.fn(async () => undefined),
    } as unknown as ChannelModel & { close: jest.Mock };
    const internal = consumer as unknown as {
      channel: ConfirmChannel | null;
      connection: ChannelModel | null;
      consumerTags: string[];
    };
    internal.channel = channel;
    internal.connection = connection;
    internal.consumerTags = ['tag-1', 'tag-2'];

    await Promise.all([consumer.onModuleDestroy(), consumer.onModuleDestroy()]);
    expect(channel.cancel).toHaveBeenCalledTimes(2);
    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(connection.close).toHaveBeenCalledTimes(1);
  });
});

import { describe, expect, it, jest } from '@jest/globals';
import {
  AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE,
  AUDIENCE_DLX_EXCHANGE,
  AUDIENCE_ORDER_PAID_QUEUE,
  AudienceMessagingConsumerService,
  CONSUMER_RECONNECT_MAX_DELAY_MS,
  MAX_CONSUMER_RETRIES,
  RETRY_COUNT_HEADER,
  computeConsumerReconnectDelayMs,
} from '../../src/rabbitmq/audience-messaging.consumer.js';
import {
  CampaignOutboxPublisherService,
  computeCampaignPublishBackoffMs,
} from '../../src/rabbitmq/campaign-outbox-publisher.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const MSG_ID = '22222222-2222-4222-8222-222222222222';
const USER_1 = '33333333-3333-4333-8333-333333333333';
const ORDER_1 = '44444444-4444-4444-8444-444444444444';
const SESSION_1 = '55555555-5555-4555-8555-555555555555';
const EVENT_1 = '66666666-6666-4666-8666-666666666666';
const CAMPAIGN_1 = '77777777-7777-4777-8777-777777777777';

describe('CampaignOutboxPublisherService', () => {
  it('builds a strictly valid CampaignMessageRequested envelope with stable messageId and no duplicate tenantId', () => {
    const publisher = new CampaignOutboxPublisherService({} as never, {} as never);
    const envelope = publisher.buildEnvelope({
      campaign_id: CAMPAIGN_1,
      user_id: USER_1,
      tenant_id: TENANT_A,
      channel: 'SMS_MOCK',
      title: 'Reminder',
      message: 'Starts tonight!',
      created_at: new Date('2026-12-28T12:00:00Z'),
      request_message_id: MSG_ID,
      request_publish_attempts: 2,
    });

    expect(envelope.messageId).toBe(MSG_ID);
    expect(envelope.tenantId).toBe(TENANT_A);
    expect(envelope.producer).toBe('audience-service');
    expect(envelope.data.channel).toBe('SMS_MOCK');
    expect('tenantId' in envelope.data).toBe(false);
  });

  it('computes bounded exponential backoff for retries', () => {
    expect(computeCampaignPublishBackoffMs(0)).toBe(5_000);
    expect(computeCampaignPublishBackoffMs(1)).toBe(10_000);
    expect(computeCampaignPublishBackoffMs(2)).toBe(20_000);
    expect(computeCampaignPublishBackoffMs(99)).toBe(300_000);
  });

  it('publishes mandatory persistent messages and marks requestPublishedAt only after confirm', async () => {
    const row = {
      campaign_id: CAMPAIGN_1,
      user_id: USER_1,
      tenant_id: TENANT_A,
      channel: 'IN_APP',
      title: 'VIP Update',
      message: 'Doors open at 19:00',
      created_at: new Date('2026-12-28T12:00:00Z'),
      request_message_id: MSG_ID,
      request_publish_attempts: 0,
    };
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      campaignRecipient: { updateMany },
    };
    const publisher = new CampaignOutboxPublisherService(
      prisma as never,
      { get: () => 'amqp://localhost:5672' } as never,
    );

    const publish = jest.fn(
      (
        _exchange: string,
        _routingKey: string,
        _body: Buffer,
        _options: Record<string, unknown>,
        cb: (err: unknown) => void,
      ) => {
        expect(updateMany).not.toHaveBeenCalled();
        cb(null);
        return true;
      },
    );
    const fakeChannel = {
      publish,
      close: jest.fn(async () => undefined),
    };

    jest
      .spyOn(publisher as unknown as { claimDueRecipients: () => Promise<typeof row[]> }, 'claimDueRecipients')
      .mockResolvedValueOnce([row]);
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<typeof fakeChannel> }, 'ensureConfirmChannel')
      .mockResolvedValueOnce(fakeChannel);

    const summary = await publisher.publishPendingBatch(10, {
      leaseRenewIntervalMs: 60_000,
    });
    expect(summary).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(publish).toHaveBeenCalledWith(
      'saas.events',
      'audience.campaign.message-requested.v1',
      expect.any(Buffer),
      expect.objectContaining({
        persistent: true,
        mandatory: true,
        messageId: MSG_ID,
        type: 'CampaignMessageRequested',
      }),
      expect.any(Function),
    );
    expect(updateMany).toHaveBeenCalledTimes(1);
    const updateArg = (updateMany.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0];
    expect(updateArg.data.requestPublishedAt).toBeInstanceOf(Date);
    expect(updateArg.data.requestClaimToken).toBeNull();
  });

  it('records attempt and backoff without marking published when RabbitMQ returns unroutable message', async () => {
    const row = {
      campaign_id: CAMPAIGN_1,
      user_id: USER_1,
      tenant_id: TENANT_A,
      channel: 'IN_APP',
      title: 'VIP Update',
      message: 'Doors open at 19:00',
      created_at: new Date('2026-12-28T12:00:00Z'),
      request_message_id: MSG_ID,
      request_publish_attempts: 1,
    };
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      campaignRecipient: { updateMany },
    };
    const publisher = new CampaignOutboxPublisherService(
      prisma as never,
      { get: () => 'amqp://localhost:5672' } as never,
    );

    const fakeChannel = {
      publish: jest.fn(
        (
          _exchange: string,
          _routingKey: string,
          _body: Buffer,
          _options: Record<string, unknown>,
          _cb: (err: unknown) => void,
        ) => {
          (
            publisher as unknown as {
              handleReturnedMessage: (msg: unknown, ch: unknown) => void;
            }
          ).handleReturnedMessage(
            {
              fields: { replyCode: 312, replyText: 'NO_ROUTE' },
              properties: { messageId: MSG_ID },
            },
            fakeChannel,
          );
          return true;
        },
      ),
      close: jest.fn(async () => undefined),
    };

    jest
      .spyOn(publisher as unknown as { claimDueRecipients: () => Promise<typeof row[]> }, 'claimDueRecipients')
      .mockResolvedValueOnce([row]);
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<typeof fakeChannel> }, 'ensureConfirmChannel')
      .mockResolvedValueOnce(fakeChannel);

    const summary = await publisher.publishPendingBatch(10, {
      leaseRenewIntervalMs: 60_000,
    });
    expect(summary).toEqual({ claimed: 1, published: 0, failed: 1 });
    expect(updateMany).toHaveBeenCalledTimes(1);
    const updateArg = (updateMany.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0];
    expect(updateArg.data.requestPublishedAt).toBeUndefined();
    expect(updateArg.data.requestPublishAttempts).toBe(2);
    expect(updateArg.data.requestNextPublishAt).toBeInstanceOf(Date);
    expect(String(updateArg.data.requestLastPublishError)).toContain('NO_ROUTE');
  });
});

describe('AudienceMessagingConsumerService', () => {
  it('asserts only Audience-owned queues and DLQs bound to saas.events', async () => {
    const channel = {
      assertExchange: jest.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
      assertQueue: jest.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
      bindQueue: jest.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    };
    const consumer = new AudienceMessagingConsumerService(
      {} as never,
      {} as never,
      {} as never,
    );

    await consumer.assertAudienceTopology(channel as never);

    expect(channel.assertExchange).toHaveBeenCalledWith('saas.events', 'topic', {
      durable: true,
    });
    expect(channel.assertExchange).toHaveBeenCalledWith(AUDIENCE_DLX_EXCHANGE, 'direct', {
      durable: true,
    });
    const assertedQueues = channel.assertQueue.mock.calls.map((c) => c[0]);
    expect(assertedQueues).toContain(AUDIENCE_ORDER_PAID_QUEUE);
    expect(assertedQueues).toContain(AUDIENCE_CAMPAIGN_DELIVERY_RESULT_QUEUE);
    expect(assertedQueues).not.toContain('ticketing.order.paid.v1.queue');
  });

  it('ACKs valid OrderPaid, DLQs malformed/wrong-version, and retries transient errors up to limit', async () => {
    const customers = {
      recordOrderPaid: jest.fn(async () => ({ inserted: true, purchaseHistoryId: 'id' })),
    };
    const consumer = new AudienceMessagingConsumerService(
      {} as never,
      customers as never,
      {} as never,
    );

    const valid = {
      messageId: MSG_ID,
      messageType: 'OrderPaid',
      version: 1,
      occurredAt: '2026-12-28T12:00:00Z',
      producer: 'ticketing-service',
      tenantId: TENANT_A,
      data: {
        orderId: ORDER_1,
        userId: USER_1,
        sessionId: SESSION_1,
        eventId: EVENT_1,
        eventTitle: 'Jazz Night',
        eventCategory: 'CONCERT',
        amount: '500000',
        paidAt: '2026-12-28T12:00:00Z',
      },
    };

    expect(
      await consumer.processOrderPaidMessage(Buffer.from(JSON.stringify(valid))),
    ).toEqual({ action: 'ACK' });

    expect(
      await consumer.processOrderPaidMessage(
        Buffer.from(JSON.stringify({ ...valid, version: 2 })),
      ),
    ).toMatchObject({ action: 'DLQ' });

    customers.recordOrderPaid.mockRejectedValueOnce(new Error('DB timeout'));
    expect(
      await consumer.processOrderPaidMessage(Buffer.from(JSON.stringify(valid)), 0),
    ).toMatchObject({ action: 'RETRY', nextRetryCount: 1 });

    customers.recordOrderPaid.mockRejectedValueOnce(new Error('DB timeout'));
    expect(
      await consumer.processOrderPaidMessage(
        Buffer.from(JSON.stringify(valid)),
        MAX_CONSUMER_RETRIES,
      ),
    ).toMatchObject({ action: 'DLQ' });
  });

  it('accepts only final SUCCESS/FAILED CampaignDeliveryResult statuses and DLQs SENT/DELIVERED or rejected messages', async () => {
    const campaigns = {
      applyDeliveryResult: jest.fn(async (_input: unknown) => ({
        kind: 'APPLIED',
        campaignStatus: 'COMPLETED',
        completedAt: new Date(),
      })),
    };
    const consumer = new AudienceMessagingConsumerService(
      {} as never,
      {} as never,
      campaigns as never,
    );

    const baseResult = {
      messageId: MSG_ID,
      messageType: 'CampaignDeliveryResult',
      version: 1,
      occurredAt: '2026-12-28T12:05:00Z',
      producer: 'notification-service',
      tenantId: TENANT_A,
      data: {
        campaignId: CAMPAIGN_1,
        recipientUserId: USER_1,
        status: 'SUCCESS',
        attemptedAt: '2026-12-28T12:04:55Z',
      },
    };

    expect(
      await consumer.processCampaignDeliveryResultMessage(
        Buffer.from(JSON.stringify(baseResult)),
      ),
    ).toEqual({ action: 'ACK' });

    expect(
      await consumer.processCampaignDeliveryResultMessage(
        Buffer.from(
          JSON.stringify({ ...baseResult, data: { ...baseResult.data, status: 'SENT' } }),
        ),
      ),
    ).toMatchObject({ action: 'DLQ' });
    expect(campaigns.applyDeliveryResult).toHaveBeenCalledTimes(1);

    campaigns.applyDeliveryResult.mockResolvedValueOnce({
      kind: 'REJECTED',
      reason: 'Tenant mismatch for campaign',
    } as never);
    expect(
      await consumer.processCampaignDeliveryResultMessage(
        Buffer.from(JSON.stringify(baseResult)),
      ),
    ).toMatchObject({ action: 'DLQ', reason: 'Tenant mismatch for campaign' });

    await consumer.processCampaignDeliveryResultMessage(
      Buffer.from(
        JSON.stringify({
          ...baseResult,
          data: {
            ...baseResult.data,
            status: 'FAILED',
            errorMessage: 'Downstream SMS provider rejected recipient',
          },
        }),
      ),
    );
    expect(campaigns.applyDeliveryResult).toHaveBeenLastCalledWith({
      tenantId: TENANT_A,
      resultMessageId: MSG_ID,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'FAILED',
      attemptedAt: '2026-12-28T12:04:55Z',
      errorMessage: 'Downstream SMS provider rejected recipient',
    });
  });

  it('computes bounded exponential backoff for consumer reconnects', () => {
    expect(computeConsumerReconnectDelayMs(0)).toBe(5_000);
    expect(computeConsumerReconnectDelayMs(1)).toBe(10_000);
    expect(computeConsumerReconnectDelayMs(2)).toBe(20_000);
    expect(computeConsumerReconnectDelayMs(3)).toBe(40_000);
    expect(computeConsumerReconnectDelayMs(4)).toBe(CONSUMER_RECONNECT_MAX_DELAY_MS);
    expect(computeConsumerReconnectDelayMs(20)).toBe(CONSUMER_RECONNECT_MAX_DELAY_MS);
  });

  it('ACKs original message ONLY after retry publish receives broker confirmation on ConfirmChannel', async () => {
    const consumer = new AudienceMessagingConsumerService(
      {} as never,
      {} as never,
      {} as never,
    );
    const ack = jest.fn();
    const nack = jest.fn();
    const publish = jest.fn(
      (
        _exchange: string,
        _routingKey: string,
        _body: Buffer,
        _options: Record<string, unknown>,
        cb: (err: unknown) => void,
      ) => {
        expect(ack).not.toHaveBeenCalled();
        cb(null);
        return true;
      },
    );
    const fakeChannel = {
      ack,
      nack,
      publish,
      close: jest.fn(async () => undefined),
    };
    const fakeConnection = { close: jest.fn(async () => undefined) };

    (consumer as unknown as { channel: unknown; connection: unknown }).channel = fakeChannel;
    (consumer as unknown as { channel: unknown; connection: unknown }).connection = fakeConnection;

    const msg = {
      content: Buffer.from('{"test":true}'),
      properties: {
        contentType: 'application/json',
        contentEncoding: 'utf-8',
        messageId: MSG_ID,
        correlationId: 'corr-1',
        type: 'OrderPaid',
        timestamp: 123456,
        headers: { 'x-origin': 'ticketing' },
      },
    };

    await consumer.applyDecision(
      fakeChannel as never,
      AUDIENCE_ORDER_PAID_QUEUE,
      msg as never,
      { action: 'RETRY', nextRetryCount: 2, reason: 'Transient DB error' },
      fakeConnection as never,
    );

    expect(publish).toHaveBeenCalledWith(
      '',
      AUDIENCE_ORDER_PAID_QUEUE,
      msg.content,
      expect.objectContaining({
        persistent: true,
        mandatory: true,
        messageId: MSG_ID,
        correlationId: 'corr-1',
        type: 'OrderPaid',
        timestamp: 123456,
        headers: {
          'x-origin': 'ticketing',
          [RETRY_COUNT_HEADER]: 2,
        },
      }),
      expect.any(Function),
    );
    expect(ack).toHaveBeenCalledTimes(1);
    expect(nack).not.toHaveBeenCalled();
  });

  it('does NOT ACK original message and recycles channel when retry publish is NACKed', async () => {
    const consumer = new AudienceMessagingConsumerService(
      {} as never,
      {} as never,
      {} as never,
    );
    const ack = jest.fn();
    const nack = jest.fn();
    const channelClose = jest.fn(async () => undefined);
    const connectionClose = jest.fn(async () => undefined);
    const fakeChannel = {
      ack,
      nack,
      publish: jest.fn(
        (
          _exchange: string,
          _routingKey: string,
          _body: Buffer,
          _options: Record<string, unknown>,
          cb: (err: unknown) => void,
        ) => {
          cb(new Error('broker NACK'));
          return true;
        },
      ),
      close: channelClose,
    };
    const fakeConnection = { close: connectionClose };

    (consumer as unknown as { channel: unknown; connection: unknown }).channel = fakeChannel;
    (consumer as unknown as { channel: unknown; connection: unknown }).connection = fakeConnection;

    const msg = {
      content: Buffer.from('{"test":true}'),
      properties: { messageId: MSG_ID, headers: {} },
    };

    await consumer.applyDecision(
      fakeChannel as never,
      AUDIENCE_ORDER_PAID_QUEUE,
      msg as never,
      { action: 'RETRY', nextRetryCount: 1, reason: 'Transient error' },
      fakeConnection as never,
    );

    expect(ack).not.toHaveBeenCalled();
    expect(nack).not.toHaveBeenCalled();
    expect(channelClose).toHaveBeenCalledTimes(1);
    expect(connectionClose).toHaveBeenCalledTimes(1);
    expect((consumer as unknown as { channel: unknown }).channel).toBeNull();
    expect((consumer as unknown as { reconnectTimer: unknown }).reconnectTimer).not.toBeNull();

    await consumer.onModuleDestroy();
    expect((consumer as unknown as { reconnectTimer: unknown }).reconnectTimer).toBeNull();
  });

  it('rejects in-flight retry confirms when channel closes or message is returned unroutable', async () => {
    const consumer = new AudienceMessagingConsumerService(
      {} as never,
      {} as never,
      {} as never,
    );
    const ack = jest.fn();
    const fakeChannel = {
      ack,
      nack: jest.fn(),
      publish: jest.fn(() => true),
      close: jest.fn(async () => undefined),
    };
    const fakeConnection = { close: jest.fn(async () => undefined) };

    (consumer as unknown as { channel: unknown; connection: unknown }).channel = fakeChannel;
    (consumer as unknown as { channel: unknown; connection: unknown }).connection = fakeConnection;

    const msg = {
      content: Buffer.from('{"test":true}'),
      properties: { messageId: MSG_ID, headers: {} },
    };

    const decisionPromise = consumer.applyDecision(
      fakeChannel as never,
      AUDIENCE_ORDER_PAID_QUEUE,
      msg as never,
      { action: 'RETRY', nextRetryCount: 1, reason: 'DB busy' },
      fakeConnection as never,
    );

    (
      consumer as unknown as {
        handleDisconnect: (reason: string, conn: unknown, ch: unknown) => void;
      }
    ).handleDisconnect('channel closed', fakeConnection, fakeChannel);

    await decisionPromise;
    expect(ack).not.toHaveBeenCalled();
    expect((consumer as unknown as { channel: unknown }).channel).toBeNull();
    await consumer.onModuleDestroy();
  });
});

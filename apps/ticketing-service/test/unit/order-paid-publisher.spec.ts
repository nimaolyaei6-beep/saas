import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import {
  MESSAGE_TYPES,
  ROUTING_KEYS,
  SAAS_EVENTS_EXCHANGE,
  SAAS_EVENTS_EXCHANGE_TYPE,
  SERVICE_NAMES,
  orderPaidMessageSchema,
} from '@event-saas/messaging-contracts';
import type { ConfirmChannel } from 'amqplib';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import {
  ORDER_PAID_RETENTION_QUEUE,
  OUTBOX_MAX_BACKOFF_MS,
  OrderPaidPublisherService,
  computePublishBackoffMs,
} from '../../src/rabbitmq/order-paid-publisher.service.js';

const PAYMENT_ROW = {
  payment_id: '11111111-1111-4111-8111-111111111111',
  order_id: '22222222-2222-4222-8222-222222222222',
  tenant_id: '33333333-3333-4333-8333-333333333333',
  user_id: '44444444-4444-4444-8444-444444444444',
  session_id: '55555555-5555-4555-8555-555555555555',
  event_id: '66666666-6666-4666-8666-666666666666',
  event_title: 'Symphony Night',
  event_category: 'CONCERT',
  amount: 9007199254740993n,
  paid_at: new Date('2026-12-28T10:05:00.000Z'),
  order_paid_message_id: '77777777-7777-4777-8777-777777777777',
  order_paid_publish_attempts: 0,
};

function makeFakeChannel(
  publishBehavior: (
    opts: { messageId?: string; persistent?: boolean; mandatory?: boolean },
    cb: (err: unknown) => void,
    emitter: EventEmitter,
  ) => void,
) {
  const emitter = new EventEmitter();
  const channel = Object.assign(emitter, {
    assertExchange: jest.fn(async () => ({ exchange: SAAS_EVENTS_EXCHANGE })),
    assertQueue: jest.fn(async () => ({ queue: ORDER_PAID_RETENTION_QUEUE })),
    bindQueue: jest.fn(async () => ({})),
    publish: jest.fn(
      (
        _exchange: string,
        _routingKey: string,
        _content: Buffer,
        options: { messageId?: string; persistent?: boolean; mandatory?: boolean },
        cb: (err: unknown) => void,
      ) => {
        publishBehavior(options, cb, emitter);
        return true;
      },
    ),
    close: jest.fn(async () => undefined),
  });
  return channel as unknown as ConfirmChannel & EventEmitter;
}

describe('OrderPaidPublisherService', () => {
  const baseService = new OrderPaidPublisherService(
    {} as unknown as PrismaService,
    {} as unknown as ConfigService<AppEnvConfig, true>,
  );

  it('computes bounded exponential backoff without overflowing', () => {
    expect(computePublishBackoffMs(0)).toBe(5_000);
    expect(computePublishBackoffMs(1)).toBe(10_000);
    expect(computePublishBackoffMs(2)).toBe(20_000);
    expect(computePublishBackoffMs(10)).toBe(OUTBOX_MAX_BACKOFF_MS);
    expect(computePublishBackoffMs(100)).toBe(OUTBOX_MAX_BACKOFF_MS);
  });

  it('builds a strictly valid OrderPaid v1 envelope with decimal string amount and tenantId in envelope only', () => {
    const envelope = baseService.buildEnvelope(PAYMENT_ROW);

    expect(orderPaidMessageSchema.parse(envelope)).toEqual(envelope);
    expect(envelope.messageType).toBe(MESSAGE_TYPES.ORDER_PAID);
    expect(envelope.producer).toBe(SERVICE_NAMES.TICKETING);
    expect(envelope.version).toBe(1);
    expect(envelope.tenantId).toBe('33333333-3333-4333-8333-333333333333');
    expect(envelope.data.amount).toBe('9007199254740993');
    expect('tenantId' in envelope.data).toBe(false);
    expect('payload' in envelope).toBe(false);
  });

  it('asserts durable saas.events topic exchange, durable retention queue, and exact routing key binding', async () => {
    const channel = makeFakeChannel((_opts, cb) => cb(null));
    await baseService.assertOrderPaidTopology(channel);

    expect(channel.assertExchange).toHaveBeenCalledWith(
      SAAS_EVENTS_EXCHANGE,
      SAAS_EVENTS_EXCHANGE_TYPE,
      { durable: true },
    );
    expect(channel.assertQueue).toHaveBeenCalledWith(ORDER_PAID_RETENTION_QUEUE, {
      durable: true,
    });
    expect(channel.bindQueue).toHaveBeenCalledWith(
      ORDER_PAID_RETENTION_QUEUE,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.ORDER_PAID_V1,
    );
  });

  it('marks payment published ONLY after broker ACK without basic.return and fences update on claimToken', async () => {
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW]),
          $executeRaw: jest.fn(async () => 1),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    const capturedOptions: Array<{ persistent?: boolean; mandatory?: boolean; messageId?: string }> = [];
    const channel = makeFakeChannel((opts, cb) => {
      capturedOptions.push(opts);
      cb(null);
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(10, { leaseRenewIntervalMs: 0 });
    expect(summary).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(capturedOptions[0]).toMatchObject({
      persistent: true,
      mandatory: true,
      messageId: PAYMENT_ROW.order_paid_message_id,
    });
    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: PAYMENT_ROW.payment_id,
          orderPaidClaimToken: expect.any(String),
          orderPaidPublishedAt: null,
        },
        data: expect.objectContaining({
          orderPaidPublishedAt: expect.any(Date),
          orderPaidNextPublishAt: null,
          orderPaidLastError: null,
          orderPaidClaimToken: null,
          orderPaidClaimExpiresAt: null,
        }),
      }),
    );
  });

  it('does NOT mark published on basic.return (unroutable) and preserves messageId for retry', async () => {
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW]),
          $executeRaw: jest.fn(async () => 1),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    const channel = makeFakeChannel((opts, cb) => {
      (publisher as unknown as { handleReturnedMessage: (msg: unknown) => void }).handleReturnedMessage({
        properties: { messageId: opts.messageId },
        fields: { replyCode: 312, replyText: 'NO_ROUTE' },
      });
      cb(null);
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(10, { leaseRenewIntervalMs: 0 });
    expect(summary).toEqual({ claimed: 1, published: 0, failed: 1 });
    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: PAYMENT_ROW.payment_id,
          orderPaidClaimToken: expect.any(String),
          orderPaidPublishedAt: null,
        },
        data: expect.objectContaining({
          orderPaidPublishAttempts: 1,
          orderPaidLastError: expect.stringContaining('NO_ROUTE'),
          orderPaidClaimToken: null,
          orderPaidClaimExpiresAt: null,
        }),
      }),
    );
    const updateCall = (updateManyMock.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0];
    expect(updateCall.data.orderPaidPublishedAt).toBeUndefined();
    expect(updateCall.data.orderPaidMessageId).toBeUndefined();
  });

  it('does NOT mark published on broker NACK and schedules backoff retry', async () => {
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW]),
          $executeRaw: jest.fn(async () => 1),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    const channel = makeFakeChannel((_opts, cb) => {
      cb(new Error('broker nack'));
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(10, { leaseRenewIntervalMs: 0 });
    expect(summary).toEqual({ claimed: 1, published: 0, failed: 1 });
    const updateCall = (updateManyMock.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0];
    expect(updateCall.data.orderPaidPublishedAt).toBeUndefined();
    expect(updateCall.data.orderPaidPublishAttempts).toBe(1);
    expect(updateCall.data.orderPaidLastError).toContain('broker nack');
  });

  it('rejects in-flight publishes cleanly when broker channel closes or errors', async () => {
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW]),
          $executeRaw: jest.fn(async () => 1),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    const channel = makeFakeChannel(() => {
      setImmediate(() => {
        (publisher as unknown as { rejectAllInFlight: (err: Error) => void }).rejectAllInFlight(
          new Error('RabbitMQ confirm channel closed before confirmation'),
        );
      });
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(10, { leaseRenewIntervalMs: 0 });
    expect(summary).toEqual({ claimed: 1, published: 0, failed: 1 });
    const updateCall = (updateManyMock.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0];
    expect(updateCall.data.orderPaidLastError).toContain('closed before confirmation');
  });

  it('skips finalization and failure updates when a stale owner lost its claimToken', async () => {
    const updateManyMock = jest.fn(async () => ({ count: 0 }));
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW]),
          $executeRaw: jest.fn(async () => 1),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    const ackChannel = makeFakeChannel((_opts, cb) => cb(null));
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(ackChannel);

    const ackSummary = await publisher.publishPendingBatch(10, { leaseRenewIntervalMs: 0 });
    expect(ackSummary).toEqual({ claimed: 1, published: 0, failed: 0 });

    const nackChannel = makeFakeChannel((_opts, cb) => cb(new Error('late nack')));
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(nackChannel);

    const nackSummary = await publisher.publishPendingBatch(10, { leaseRenewIntervalMs: 0 });
    expect(nackSummary).toEqual({ claimed: 1, published: 0, failed: 1 });
    expect(updateManyMock).toHaveBeenCalledTimes(2);
  });

  it('renews claim lease via heartbeat deterministically while waiting for broker confirm', async () => {
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    let resolveConfirm!: () => void;
    let renewCount = 0;
    const renewExecuteRaw = jest.fn(async () => {
      renewCount += 1;
      if (renewCount >= 2 && resolveConfirm) {
        resolveConfirm();
      }
      return 1;
    });
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW]),
          $executeRaw: jest.fn(async () => 1),
        }),
      ),
      $executeRaw: renewExecuteRaw,
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    const channel = makeFakeChannel((_opts, cb) => {
      resolveConfirm = () => cb(null);
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(10, {
      leaseSeconds: 60,
      leaseRenewIntervalMs: 15,
      confirmTimeoutMs: 5_000,
    });
    expect(summary).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(renewExecuteRaw.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(updateManyMock).toHaveBeenCalledTimes(1);
  });

  it('fails cleanly when RabbitMQ publisher confirm exceeds confirmTimeoutMs', async () => {
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW]),
          $executeRaw: jest.fn(async () => 1),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    const channel = makeFakeChannel(() => {
      // Intentionally never confirm to trigger confirmTimeoutMs
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(10, {
      leaseRenewIntervalMs: 0,
      confirmTimeoutMs: 40,
    });
    expect(summary).toEqual({ claimed: 1, published: 0, failed: 1 });
    const updateCall = (updateManyMock.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0];
    expect(updateCall.data.orderPaidLastError).toContain('Timed out waiting for RabbitMQ publisher confirm');
  });
});

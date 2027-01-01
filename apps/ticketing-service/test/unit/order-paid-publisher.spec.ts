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
  venue_city_snapshot: 'Tehran',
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
    expect(envelope.data.venueCity).toBe('Tehran');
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

  it('keeps leases renewed for queued payments waiting behind a slow earlier payment', async () => {
    const PAYMENT_ROW_2 = {
      ...PAYMENT_ROW,
      payment_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      order_paid_message_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    };
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    const renewedIds: string[] = [];
    let releaseFirst!: () => void;

    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW, PAYMENT_ROW_2]),
          $executeRaw: jest.fn(async () => 2),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );
    jest.spyOn(publisher, 'renewClaimLease').mockImplementation(async (paymentId) => {
      renewedIds.push(paymentId);
      if (renewedIds.includes(PAYMENT_ROW_2.payment_id) && releaseFirst) {
        releaseFirst();
      }
      return true;
    });

    let callIdx = 0;
    const channel = makeFakeChannel((_opts, cb) => {
      callIdx += 1;
      if (callIdx === 1) {
        releaseFirst = () => cb(null);
      } else {
        cb(null);
      }
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(20, {
      leaseSeconds: 60,
      leaseRenewIntervalMs: 15,
      confirmTimeoutMs: 5_000,
    });

    expect(summary).toEqual({ claimed: 2, published: 2, failed: 0 });
    expect(renewedIds).toContain(PAYMENT_ROW.payment_id);
    expect(renewedIds).toContain(PAYMENT_ROW_2.payment_id);
  });

  it('skips publishing a queued payment and skips finalizing an in-flight payment once renewClaimLease returns false', async () => {
    const PAYMENT_ROW_2 = {
      ...PAYMENT_ROW,
      payment_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      order_paid_message_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    };
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    let releaseFirst!: () => void;

    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW, PAYMENT_ROW_2]),
          $executeRaw: jest.fn(async () => 2),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );
    jest.spyOn(publisher, 'renewClaimLease').mockImplementation(async () => {
      if (releaseFirst) {
        setTimeout(() => releaseFirst(), 20);
      }
      return false;
    });

    const publishedIds: string[] = [];
    const channel = makeFakeChannel((opts, cb) => {
      publishedIds.push(opts.messageId ?? '');
      releaseFirst = () => cb(null);
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(20, {
      leaseSeconds: 60,
      leaseRenewIntervalMs: 10,
      confirmTimeoutMs: 5_000,
    });

    // Neither lost payment should be finalized, and payment 2 must NEVER start publishing.
    expect(summary).toEqual({ claimed: 2, published: 0, failed: 0 });
    expect(publishedIds).toEqual([PAYMENT_ROW.order_paid_message_id]);
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it('prevents overlapping publishPendingBatch executions when @Interval races a post-commit nudge', async () => {
    let activeClaims = 0;
    let maxConcurrentClaims = 0;
    let txCount = 0;
    const updateManyMock = jest.fn(async () => ({ count: 1 }));

    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => {
        activeClaims += 1;
        maxConcurrentClaims = Math.max(maxConcurrentClaims, activeClaims);
        txCount += 1;
        const rows = txCount === 1 ? [PAYMENT_ROW] : [];
        try {
          await new Promise((r) => setTimeout(r, 25));
          return await cb({
            $queryRaw: jest.fn(async () => rows),
            $executeRaw: jest.fn(async () => rows.length),
          });
        } finally {
          activeClaims -= 1;
        }
      }),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    const channel = makeFakeChannel((_opts, cb) => {
      setTimeout(() => cb(null), 30);
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const [nudgeA, tickB, nudgeC] = await Promise.all([
      publisher.publishPendingBatch(10, { leaseRenewIntervalMs: 0 }),
      publisher.handleScheduledPublish().then(() => 'tick-done'),
      publisher.publishPendingBatch(10, { leaseRenewIntervalMs: 0 }),
    ]);

    expect(maxConcurrentClaims).toBe(1);
    expect(tickB).toBe('tick-done');
    expect(nudgeA).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(nudgeC).toEqual(nudgeA);
    expect(updateManyMock).toHaveBeenCalledTimes(1);
  });

  it('shares a single ensureConfirmChannel initialization across concurrent callers and recovers after failure', async () => {
    const publisher = new OrderPaidPublisherService(
      {} as unknown as PrismaService,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );
    const channel1 = makeFakeChannel((_opts, cb) => cb(null));
    let attempts = 0;

    const initSpy = jest
      .spyOn(
        publisher as unknown as { initializeConfirmChannel: () => Promise<ConfirmChannel> },
        'initializeConfirmChannel',
      )
      .mockImplementation(async () => {
        attempts += 1;
        await new Promise((r) => setTimeout(r, 25));
        if (attempts === 1) {
          throw new Error('broker temporarily unreachable');
        }
        (publisher as unknown as { channel: ConfirmChannel }).channel = channel1;
        return channel1;
      });

    const firstWave = await Promise.allSettled([
      (publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }).ensureConfirmChannel(),
      (publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }).ensureConfirmChannel(),
      (publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }).ensureConfirmChannel(),
    ]);
    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(firstWave.every((r) => r.status === 'rejected')).toBe(true);

    const secondWave = await Promise.all([
      (publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }).ensureConfirmChannel(),
      (publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }).ensureConfirmChannel(),
    ]);
    expect(initSpy).toHaveBeenCalledTimes(2);
    expect(secondWave[0]).toBe(channel1);
    expect(secondWave[1]).toBe(channel1);
  });

  it('never lets an older channel reset or close a newer active channel or reject its confirms', async () => {
    const publisher = new OrderPaidPublisherService(
      {} as unknown as PrismaService,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );
    const oldChannel = makeFakeChannel(() => undefined);
    const newChannel = makeFakeChannel(() => undefined);
    const newCloseSpy = jest.spyOn(newChannel, 'close');

    (publisher as unknown as { channel: ConfirmChannel }).channel = newChannel;

    const oldPromise = (
      publisher as unknown as {
        publishMandatoryWithConfirm: (c: ConfirmChannel, m: unknown, t: number) => Promise<void>;
      }
    ).publishMandatoryWithConfirm(
      oldChannel,
      baseService.buildEnvelope({
        ...PAYMENT_ROW,
        order_paid_message_id: '12121212-1212-4121-8121-121212121212',
      }),
      5_000,
    );

    const newPromise = (
      publisher as unknown as {
        publishMandatoryWithConfirm: (c: ConfirmChannel, m: unknown, t: number) => Promise<void>;
      }
    ).publishMandatoryWithConfirm(
      newChannel,
      baseService.buildEnvelope({
        ...PAYMENT_ROW,
        order_paid_message_id: '34343434-3434-4343-8343-343434343434',
      }),
      5_000,
    );

    await (
      publisher as unknown as {
        resetBrokerHandles: (r?: Error, expected?: ConfirmChannel) => Promise<void>;
      }
    ).resetBrokerHandles(new Error('old channel failed'), oldChannel);

    await expect(oldPromise).rejects.toThrow('old channel failed');
    expect((publisher as unknown as { channel: ConfirmChannel | null }).channel).toBe(newChannel);
    expect(newCloseSpy).not.toHaveBeenCalled();

    // Clean up newPromise via full reset (simulating shutdown)
    await (
      publisher as unknown as {
        resetBrokerHandles: (r?: Error) => Promise<void>;
      }
    ).resetBrokerHandles(new Error('shutdown'));
    await expect(newPromise).rejects.toThrow('shutdown');
  });

  it('fails closed when renewClaimLease rejects: skips queued publish, skips finalization, and skips failure update/retry increment', async () => {
    const PAYMENT_ROW_2 = {
      ...PAYMENT_ROW,
      payment_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      order_paid_message_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    };
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    let settleFirst!: () => void;
    let firstMode: 'ack' | 'nack' = 'ack';

    const runScenario = async (mode: 'ack' | 'nack') => {
      firstMode = mode;
      updateManyMock.mockClear();
      const prisma = {
        $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
          cb({
            $queryRaw: jest.fn(async () => [PAYMENT_ROW, PAYMENT_ROW_2]),
            $executeRaw: jest.fn(async () => 2),
          }),
        ),
        $executeRaw: jest.fn(async () => 1),
        payment: { updateMany: updateManyMock },
      } as unknown as PrismaService;
      const publisher = new OrderPaidPublisherService(
        prisma,
        {} as unknown as ConfigService<AppEnvConfig, true>,
      );

      let renewCalls = 0;
      jest.spyOn(publisher, 'renewClaimLease').mockImplementation(async () => {
        renewCalls += 1;
        if (renewCalls >= 2 && settleFirst) {
          setTimeout(() => settleFirst(), 20);
        }
        throw new Error('database connection dropped during lease renewal');
      });

      const publishedIds: string[] = [];
      const channel = makeFakeChannel((opts, cb) => {
        publishedIds.push(opts.messageId ?? '');
        settleFirst = () =>
          cb(firstMode === 'nack' ? new Error('broker error after lease uncertainty') : null);
      });
      jest
        .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
        .mockResolvedValue(channel);

      const summary = await publisher.publishPendingBatch(20, {
        leaseSeconds: 60,
        leaseRenewIntervalMs: 10,
        confirmTimeoutMs: 5_000,
      });

      // Neither payment may be finalized, updated with a failure/retry increment, or have its claim cleared.
      expect(summary).toEqual({ claimed: 2, published: 0, failed: 0 });
      // Payment 1 was already in flight before renewal rejected; payment 2 must NEVER start publishing.
      expect(publishedIds).toEqual([PAYMENT_ROW.order_paid_message_id]);
      expect(updateManyMock).not.toHaveBeenCalled();
    };

    await runScenario('ack');
    await runScenario('nack');
  });

  it('isolates rejected renewClaimLease to the affected payment while unrelated verified claims continue normally', async () => {
    const PAYMENT_ROW_2 = {
      ...PAYMENT_ROW,
      payment_id: '99999999-9999-4999-8999-999999999999',
      order_paid_message_id: '88888888-8888-4888-8888-888888888888',
    };
    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    let releaseFirst!: () => void;

    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW, PAYMENT_ROW_2]),
          $executeRaw: jest.fn(async () => 2),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    let firstRejected = false;
    let secondVerified = false;
    jest.spyOn(publisher, 'renewClaimLease').mockImplementation(async (paymentId) => {
      if (paymentId === PAYMENT_ROW.payment_id) {
        firstRejected = true;
        if (secondVerified && releaseFirst) {
          setTimeout(() => releaseFirst(), 15);
        }
        throw new Error('transient renewal failure on payment 1');
      }
      secondVerified = true;
      if (firstRejected && releaseFirst) {
        setTimeout(() => releaseFirst(), 15);
      }
      return true;
    });

    const publishedIds: string[] = [];
    const channel = makeFakeChannel((opts, cb) => {
      publishedIds.push(opts.messageId ?? '');
      if (opts.messageId === PAYMENT_ROW.order_paid_message_id) {
        releaseFirst = () => cb(null);
      } else {
        cb(null);
      }
    });
    jest
      .spyOn(publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> }, 'ensureConfirmChannel')
      .mockResolvedValue(channel);

    const summary = await publisher.publishPendingBatch(20, {
      leaseSeconds: 60,
      leaseRenewIntervalMs: 10,
      confirmTimeoutMs: 5_000,
    });

    expect(summary).toEqual({ claimed: 2, published: 1, failed: 0 });
    expect(publishedIds).toEqual([
      PAYMENT_ROW.order_paid_message_id,
      PAYMENT_ROW_2.order_paid_message_id,
    ]);
    expect(updateManyMock).toHaveBeenCalledTimes(1);
    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: PAYMENT_ROW_2.payment_id,
          orderPaidClaimToken: expect.any(String),
          orderPaidPublishedAt: null,
        }),
        data: expect.objectContaining({
          orderPaidPublishedAt: expect.any(Date),
        }),
      }),
    );
  });

  it('waits for an in-flight renewal to settle before starting RabbitMQ publication', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    const flushMicrotasks = async (turns = 8) => {
      for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
      }
    };

    const channelDeferred = createDeferred<ConfirmChannel>();
    const renewStarted = createDeferred<void>();
    const renewDeferred = createDeferred<boolean>();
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

    jest.spyOn(publisher, 'renewClaimLease').mockImplementation(() => {
      renewStarted.resolve();
      return renewDeferred.promise;
    });

    const channel = makeFakeChannel((_opts, cb) => cb(null));
    jest
      .spyOn(
        publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> },
        'ensureConfirmChannel',
      )
      .mockReturnValue(channelDeferred.promise);

    const batchPromise = publisher.publishPendingBatch(10, {
      leaseSeconds: 60,
      leaseRenewIntervalMs: 10,
      confirmTimeoutMs: 5_000,
    });

    await renewStarted.promise;
    channelDeferred.resolve(channel);
    await flushMicrotasks();

    expect(channel.publish).not.toHaveBeenCalled();

    renewDeferred.reject(new Error('renewal rejected before publish'));
    const summary = await batchPromise;

    expect(summary).toEqual({ claimed: 1, published: 0, failed: 0 });
    expect(channel.publish).not.toHaveBeenCalled();
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it('Case A: waits for an in-flight renewal after RabbitMQ ACK before finalizing (skips on reject, proceeds on resolve)', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    const flushMicrotasks = async (turns = 8) => {
      for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
      }
    };

    const runCaseA = async (outcome: 'reject' | 'resolve') => {
      const updateManyMock = jest.fn(async () => ({ count: 1 }));
      const renewStarted = createDeferred<void>();
      const renewDeferred = createDeferred<boolean>();
      const publishStarted = createDeferred<void>();
      let ackConfirm!: () => void;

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

      jest.spyOn(publisher, 'renewClaimLease').mockImplementation(() => {
        renewStarted.resolve();
        return renewDeferred.promise;
      });

      const channel = makeFakeChannel((_opts, cb) => {
        ackConfirm = () => cb(null);
        publishStarted.resolve();
      });
      jest
        .spyOn(
          publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> },
          'ensureConfirmChannel',
        )
        .mockResolvedValue(channel);

      const batchPromise = publisher.publishPendingBatch(10, {
        leaseSeconds: 60,
        leaseRenewIntervalMs: 10,
        confirmTimeoutMs: 5_000,
      });

      await Promise.all([publishStarted.promise, renewStarted.promise]);
      ackConfirm();
      await flushMicrotasks();

      // Finalization MUST NOT start while the heartbeat renewal is unresolved.
      expect(updateManyMock).not.toHaveBeenCalled();

      if (outcome === 'reject') {
        renewDeferred.reject(new Error('renewal failed after ACK'));
        const summary = await batchPromise;
        expect(summary).toEqual({ claimed: 1, published: 0, failed: 0 });
        expect(updateManyMock).not.toHaveBeenCalled();
      } else {
        renewDeferred.resolve(true);
        const summary = await batchPromise;
        expect(summary).toEqual({ claimed: 1, published: 1, failed: 0 });
        expect(updateManyMock).toHaveBeenCalledTimes(1);
        expect(updateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: PAYMENT_ROW.payment_id,
              orderPaidClaimToken: expect.any(String),
              orderPaidPublishedAt: null,
            },
            data: expect.objectContaining({
              orderPaidPublishedAt: expect.any(Date),
              orderPaidClaimToken: null,
              orderPaidClaimExpiresAt: null,
            }),
          }),
        );
      }
    };

    await runCaseA('reject');
    await runCaseA('resolve');
  });

  it('Case B: waits for an in-flight renewal after RabbitMQ failure before updating failure state (skips on reject, proceeds on resolve)', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    const flushMicrotasks = async (turns = 8) => {
      for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
      }
    };

    const runCaseB = async (outcome: 'reject' | 'resolve') => {
      const updateManyMock = jest.fn(async () => ({ count: 1 }));
      const renewStarted = createDeferred<void>();
      const renewDeferred = createDeferred<boolean>();
      const publishStarted = createDeferred<void>();
      let nackConfirm!: () => void;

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

      jest.spyOn(publisher, 'renewClaimLease').mockImplementation(() => {
        renewStarted.resolve();
        return renewDeferred.promise;
      });

      const channel = makeFakeChannel((_opts, cb) => {
        nackConfirm = () => cb(new Error('broker nack during pending renewal'));
        publishStarted.resolve();
      });
      jest
        .spyOn(
          publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> },
          'ensureConfirmChannel',
        )
        .mockResolvedValue(channel);

      const batchPromise = publisher.publishPendingBatch(10, {
        leaseSeconds: 60,
        leaseRenewIntervalMs: 10,
        confirmTimeoutMs: 5_000,
      });

      await Promise.all([publishStarted.promise, renewStarted.promise]);
      nackConfirm();
      await flushMicrotasks();

      // Failure update MUST NOT start while the heartbeat renewal is unresolved.
      expect(updateManyMock).not.toHaveBeenCalled();

      if (outcome === 'reject') {
        renewDeferred.reject(new Error('renewal failed after NACK'));
        const summary = await batchPromise;
        expect(summary).toEqual({ claimed: 1, published: 0, failed: 0 });
        expect(updateManyMock).not.toHaveBeenCalled();
      } else {
        renewDeferred.resolve(true);
        const summary = await batchPromise;
        expect(summary).toEqual({ claimed: 1, published: 0, failed: 1 });
        expect(updateManyMock).toHaveBeenCalledTimes(1);
        expect(updateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: PAYMENT_ROW.payment_id,
              orderPaidClaimToken: expect.any(String),
              orderPaidPublishedAt: null,
            },
            data: expect.objectContaining({
              orderPaidPublishAttempts: 1,
              orderPaidNextPublishAt: expect.any(Date),
              orderPaidLastError: expect.stringContaining('broker nack during pending renewal'),
              orderPaidClaimToken: null,
              orderPaidClaimExpiresAt: null,
            }),
          }),
        );
      }
    };

    await runCaseB('reject');
    await runCaseB('resolve');
  });

  it('Case C: settling one payment keeps heartbeat renewals active for unrelated payments without marking them lost', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    const flushMicrotasks = async (turns = 8) => {
      for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
      }
    };

    const PAYMENT_ROW_2 = {
      ...PAYMENT_ROW,
      payment_id: '12345678-1234-4234-8234-123456789012',
      order_paid_message_id: '87654321-4321-4321-8321-210987654321',
    };

    const updateManyMock = jest.fn(async () => ({ count: 1 }));
    const round1P1Started = createDeferred<void>();
    const round1P2Started = createDeferred<void>();
    const round1P1 = createDeferred<boolean>();
    const round1P2 = createDeferred<boolean>();
    const round2P2Started = createDeferred<void>();
    const p1PublishStarted = createDeferred<void>();
    const p2PublishStarted = createDeferred<void>();
    let confirmP1!: () => void;
    let confirmP2!: () => void;
    const renewHistory: string[] = [];

    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [PAYMENT_ROW, PAYMENT_ROW_2]),
          $executeRaw: jest.fn(async () => 2),
        }),
      ),
      $executeRaw: jest.fn(async () => 1),
      payment: { updateMany: updateManyMock },
    } as unknown as PrismaService;
    const publisher = new OrderPaidPublisherService(
      prisma,
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );

    jest.spyOn(publisher, 'renewClaimLease').mockImplementation(async (paymentId) => {
      renewHistory.push(paymentId);
      const countForId = renewHistory.filter((id) => id === paymentId).length;
      if (paymentId === PAYMENT_ROW.payment_id && countForId === 1) {
        round1P1Started.resolve();
        return round1P1.promise;
      }
      if (paymentId === PAYMENT_ROW_2.payment_id && countForId === 1) {
        round1P2Started.resolve();
        return round1P2.promise;
      }
      if (paymentId === PAYMENT_ROW_2.payment_id && countForId >= 2) {
        round2P2Started.resolve();
        return true;
      }
      return true;
    });

    const channel = makeFakeChannel((opts, cb) => {
      if (opts.messageId === PAYMENT_ROW.order_paid_message_id) {
        confirmP1 = () => cb(null);
        p1PublishStarted.resolve();
      } else {
        confirmP2 = () => cb(null);
        p2PublishStarted.resolve();
      }
    });
    jest
      .spyOn(
        publisher as unknown as { ensureConfirmChannel: () => Promise<ConfirmChannel> },
        'ensureConfirmChannel',
      )
      .mockResolvedValue(channel);

    const batchPromise = publisher.publishPendingBatch(20, {
      leaseSeconds: 60,
      leaseRenewIntervalMs: 10,
      confirmTimeoutMs: 5_000,
    });

    await Promise.all([
      p1PublishStarted.promise,
      round1P1Started.promise,
      round1P2Started.promise,
    ]);
    confirmP1();
    await flushMicrotasks();

    // Payment 1 must wait for the in-flight round before any DB update.
    expect(updateManyMock).not.toHaveBeenCalled();

    round1P1.reject(new Error('payment 1 lease renewal failed'));
    round1P2.resolve(true);

    // Wait for payment 2 to start publishing and receive a subsequent heartbeat renewal round.
    await Promise.all([p2PublishStarted.promise, round2P2Started.promise]);
    confirmP2();

    const summary = await batchPromise;
    expect(summary).toEqual({ claimed: 2, published: 1, failed: 0 });
    expect(renewHistory.filter((id) => id === PAYMENT_ROW.payment_id)).toHaveLength(1);
    expect(renewHistory.filter((id) => id === PAYMENT_ROW_2.payment_id).length).toBeGreaterThanOrEqual(2);
    expect(updateManyMock).toHaveBeenCalledTimes(1);
    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: PAYMENT_ROW_2.payment_id,
          orderPaidClaimToken: expect.any(String),
          orderPaidPublishedAt: null,
        }),
        data: expect.objectContaining({
          orderPaidPublishedAt: expect.any(Date),
        }),
      }),
    );
  });
});

import type { ConfigService } from '@nestjs/config';
import {
  MESSAGE_TYPES,
  SERVICE_NAMES,
  orderPaidMessageSchema,
} from '@event-saas/messaging-contracts';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import {
  OUTBOX_MAX_BACKOFF_MS,
  OrderPaidPublisherService,
  computePublishBackoffMs,
} from '../../src/rabbitmq/order-paid-publisher.service.js';

describe('OrderPaidPublisherService', () => {
  const service = new OrderPaidPublisherService(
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
    const paidAt = new Date('2026-12-28T10:05:00.000Z');
    const envelope = service.buildEnvelope({
      payment_id: '11111111-1111-4111-8111-111111111111',
      order_id: '22222222-2222-4222-8222-222222222222',
      tenant_id: '33333333-3333-4333-8333-333333333333',
      user_id: '44444444-4444-4444-8444-444444444444',
      session_id: '55555555-5555-4555-8555-555555555555',
      event_id: '66666666-6666-4666-8666-666666666666',
      event_title: 'Symphony Night',
      event_category: 'CONCERT',
      amount: 9007199254740993n,
      paid_at: paidAt,
      order_paid_message_id: '77777777-7777-4777-8777-777777777777',
      order_paid_publish_attempts: 0,
    });

    expect(orderPaidMessageSchema.parse(envelope)).toEqual(envelope);
    expect(envelope.messageType).toBe(MESSAGE_TYPES.ORDER_PAID);
    expect(envelope.producer).toBe(SERVICE_NAMES.TICKETING);
    expect(envelope.version).toBe(1);
    expect(envelope.tenantId).toBe('33333333-3333-4333-8333-333333333333');
    expect(envelope.data.amount).toBe('9007199254740993');
    expect('tenantId' in envelope.data).toBe(false);
    expect('payload' in envelope).toBe(false);
  });
});

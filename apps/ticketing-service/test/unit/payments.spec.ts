import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import type { EventManagementClientService } from '../../src/event-management-client/event-management-client.service.js';
import {
  MockPaymentProvider,
  type PaymentProvider,
} from '../../src/payments/payment-provider.interface.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import type { OrderPaidPublisherService } from '../../src/rabbitmq/order-paid-publisher.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';
const PAYMENT_ID = '66666666-6666-4666-8666-666666666666';

function makeEventClient(overrides: Record<string, unknown> = {}) {
  return {
    getSessionTicketingContext: jest.fn(async () => ({
      sessionId: SESSION_ID,
      eventId: EVENT_ID,
      tenantId: TENANT_ID,
      eventTitle: 'Rock Fest',
      eventCategory: 'CONCERT',
      ticketPrice: '250000',
      eventStatus: 'PUBLISHED',
      sessionStatus: 'SCHEDULED',
      eventPendingOperation: null,
      sessionPendingOperation: null,
      sessionRevision: 1,
      salesEligible: true,
      venueId: '77777777-7777-4777-8777-777777777777',
      venueName: 'Arena',
      timeSlotId: '88888888-8888-4888-8888-888888888888',
      slotDate: '2026-12-31',
      startTime: '18:00',
      endTime: '22:00',
      ...overrides,
    })),
  } as unknown as EventManagementClientService;
}

function makePublisher() {
  return {
    publishPendingBatch: jest.fn(async () => ({ claimed: 0, published: 0, failed: 0 })),
  } as unknown as OrderPaidPublisherService;
}

describe('PaymentsService', () => {
  it('persists stable orderPaidMessageId and paidAt on SUCCESS, marks seats SOLD, and triggers publisher post-commit', async () => {
    const dbNow = new Date('2026-12-28T10:02:00.000Z');
    const expiresAt = new Date('2026-12-28T10:10:00.000Z');
    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          {
            session_id: SESSION_ID,
            accepted_revision: 1,
            active_gate_operation_id: null,
            active_gate_fencing_token: null,
            active_gate_acquired_at: null,
            last_synced_operation_id: null,
            last_released_operation_id: null,
            last_released_fencing_token: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: ORDER_ID,
            tenant_id: TENANT_ID,
            user_id: USER_ID,
            session_id: SESSION_ID,
            event_id: EVENT_ID,
            event_title: 'Rock Fest',
            event_category: 'CONCERT',
            total_amount: 500000n,
            status: 'PENDING_PAYMENT',
            expires_at: expiresAt,
          },
        ])
        .mockResolvedValueOnce([{ db_now: dbNow }])
        .mockResolvedValueOnce([{ has_closed: false }])
        .mockResolvedValueOnce([
          {
            id: 'ss-1',
            status: 'RESERVED',
            reserved_order_id: ORDER_ID,
            sales_closed: false,
          },
        ]),
      orderItem: { findMany: jest.fn(async () => [{ sessionSeatId: 'ss-1' }]) },
      payment: {
        create: jest.fn(async () => ({ id: PAYMENT_ID })),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: PAYMENT_ID,
          amount: 500000n,
          status: data.status,
          transactionRef: data.transactionRef,
          paidAt: data.paidAt,
          orderPaidMessageId: data.orderPaidMessageId,
        })),
      },
      order: {
        update: jest.fn(async () => ({
          id: ORDER_ID,
          tenantId: TENANT_ID,
          userId: USER_ID,
          sessionId: SESSION_ID,
          eventId: EVENT_ID,
          eventTitle: 'Rock Fest',
          eventCategory: 'CONCERT',
          totalAmount: 500000n,
          status: 'PAID',
          expiresAt,
        })),
      },
      sessionSeat: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };

    const prisma = {
      order: {
        findFirst: jest.fn(async () => ({
          id: ORDER_ID,
          sessionId: SESSION_ID,
          status: 'PENDING_PAYMENT',
        })),
      },
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;

    const publisher = makePublisher();
    const res = await new PaymentsService(
      prisma,
      makeEventClient(),
      publisher,
      new MockPaymentProvider(),
    ).payOrder(USER_ID, ORDER_ID, 'SUCCESS');

    expect(res.order.status).toBe('PAID');
    expect(res.order.totalAmount).toBe('500000');
    expect(res.payment.status).toBe('SUCCESS');
    expect(res.payment.paidAt).toBe(dbNow.toISOString());
    expect(res.payment.orderPaidMessageId).toBeTruthy();
    expect(tx.sessionSeat.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'SOLD', reservedOrderId: null, reservedUntil: null },
      }),
    );
    expect(publisher.publishPendingBatch).toHaveBeenCalledTimes(1);
  });

  it('marks order PAYMENT_FAILED, releases seats, preserves payment history, and skips publishing on FAIL', async () => {
    const dbNow = new Date('2026-12-28T10:02:00.000Z');
    const expiresAt = new Date('2026-12-28T10:10:00.000Z');
    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          {
            session_id: SESSION_ID,
            accepted_revision: 1,
            active_gate_operation_id: null,
            active_gate_fencing_token: null,
            active_gate_acquired_at: null,
            last_synced_operation_id: null,
            last_released_operation_id: null,
            last_released_fencing_token: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: ORDER_ID,
            tenant_id: TENANT_ID,
            user_id: USER_ID,
            session_id: SESSION_ID,
            event_id: EVENT_ID,
            event_title: 'Rock Fest',
            event_category: 'CONCERT',
            total_amount: 500000n,
            status: 'PENDING_PAYMENT',
            expires_at: expiresAt,
          },
        ])
        .mockResolvedValueOnce([{ db_now: dbNow }])
        .mockResolvedValueOnce([{ has_closed: false }])
        .mockResolvedValueOnce([
          {
            id: 'ss-1',
            status: 'RESERVED',
            reserved_order_id: ORDER_ID,
            sales_closed: false,
          },
        ]),
      orderItem: { findMany: jest.fn(async () => [{ sessionSeatId: 'ss-1' }]) },
      payment: {
        create: jest.fn(async () => ({ id: PAYMENT_ID })),
        update: jest.fn(async () => ({})),
      },
      order: { update: jest.fn(async () => ({})) },
      sessionSeat: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };

    const prisma = {
      order: {
        findFirst: jest.fn(async () => ({
          id: ORDER_ID,
          sessionId: SESSION_ID,
          status: 'PENDING_PAYMENT',
        })),
      },
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;

    const publisher = makePublisher();
    const provider: PaymentProvider = new MockPaymentProvider();

    await expect(
      new PaymentsService(prisma, makeEventClient(), publisher, provider).payOrder(
        USER_ID,
        ORDER_ID,
        'FAIL',
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.PAYMENT_REQUIRED,
      code: ERROR_CODES.PAYMENT_FAILED,
    });

    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: ORDER_ID },
      data: { status: 'PAYMENT_FAILED' },
    });
    expect(tx.sessionSeat.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['ss-1'] }, reservedOrderId: ORDER_ID, status: 'RESERVED' },
      data: { status: 'AVAILABLE', reservedOrderId: null, reservedUntil: null },
    });
    expect(publisher.publishPendingBatch).not.toHaveBeenCalled();
  });

  it('rejects paying terminal orders (PAID, PAYMENT_FAILED, EXPIRED)', async () => {
    const cases = [
      ['PAID', ERROR_CODES.ORDER_ALREADY_PAID],
      ['PAYMENT_FAILED', ERROR_CODES.ORDER_PAYMENT_FAILED],
      ['EXPIRED', ERROR_CODES.ORDER_EXPIRED],
    ] as const;

    for (const [status, expectedCode] of cases) {
      const prisma = {
        order: {
          findFirst: jest.fn(async () => ({ id: ORDER_ID, sessionId: SESSION_ID, status })),
        },
        $transaction: jest.fn(),
      } as unknown as PrismaService;

      await expect(
        new PaymentsService(
          prisma,
          makeEventClient(),
          makePublisher(),
          new MockPaymentProvider(),
        ).payOrder(USER_ID, ORDER_ID),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        code: expectedCode,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it('fails closed during payment when Event or Session has a pending closure operation', async () => {
    const prisma = {
      order: {
        findFirst: jest.fn(async () => ({
          id: ORDER_ID,
          sessionId: SESSION_ID,
          status: 'PENDING_PAYMENT',
        })),
      },
      $transaction: jest.fn(),
    } as unknown as PrismaService;

    await expect(
      new PaymentsService(
        prisma,
        makeEventClient({ sessionPendingOperation: 'CANCEL', salesEligible: false }),
        makePublisher(),
        new MockPaymentProvider(),
      ).payOrder(USER_ID, ORDER_ID, 'SUCCESS'),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SALES_CLOSED,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects payment under advisory lock when control state is missing/invalid, gate is active, revision is stale, or sales_closed tombstone exists', async () => {
    const basePrisma = (tx: unknown) =>
      ({
        order: {
          findFirst: jest.fn(async () => ({
            id: ORDER_ID,
            sessionId: SESSION_ID,
            status: 'PENDING_PAYMENT',
          })),
        },
        $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
      }) as unknown as PrismaService;

    const makeControlTx = (controlRow: Record<string, unknown> | null) => ({
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce(controlRow ? [controlRow] : []),
      order: { update: jest.fn() },
      payment: { create: jest.fn() },
    });

    // Missing control -> fail closed
    const txMissing = makeControlTx(null);
    await expect(
      new PaymentsService(
        basePrisma(txMissing),
        makeEventClient({ sessionRevision: 1 }),
        makePublisher(),
        new MockPaymentProvider(),
      ).payOrder(USER_ID, ORDER_ID, 'SUCCESS'),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_NOT_SALEABLE,
    });
    expect(txMissing.payment.create).not.toHaveBeenCalled();

    // Invalid control accepted_revision < 1 -> fail closed
    const txInvalid = makeControlTx({
      session_id: SESSION_ID,
      accepted_revision: 0,
      active_gate_operation_id: null,
      active_gate_fencing_token: null,
      active_gate_acquired_at: null,
      last_synced_operation_id: null,
      last_released_operation_id: null,
      last_released_fencing_token: null,
    });
    await expect(
      new PaymentsService(
        basePrisma(txInvalid),
        makeEventClient({ sessionRevision: 1 }),
        makePublisher(),
        new MockPaymentProvider(),
      ).payOrder(USER_ID, ORDER_ID, 'SUCCESS'),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_NOT_SALEABLE,
    });

    // Active update gate -> fail closed
    const txGated = makeControlTx({
      session_id: SESSION_ID,
      accepted_revision: 1,
      active_gate_operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      active_gate_fencing_token: 1,
      active_gate_acquired_at: new Date(),
      last_synced_operation_id: null,
      last_released_operation_id: null,
      last_released_fencing_token: null,
    });
    await expect(
      new PaymentsService(
        basePrisma(txGated),
        makeEventClient({ sessionRevision: 1 }),
        makePublisher(),
        new MockPaymentProvider(),
      ).payOrder(USER_ID, ORDER_ID, 'SUCCESS'),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_NOT_SALEABLE,
    });

    // Stale preflight revision after update released gate -> SESSION_REVISION_MISMATCH
    const txStale = makeControlTx({
      session_id: SESSION_ID,
      accepted_revision: 2,
      active_gate_operation_id: null,
      active_gate_fencing_token: null,
      active_gate_acquired_at: null,
      last_synced_operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      last_released_operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      last_released_fencing_token: 1,
    });
    await expect(
      new PaymentsService(
        basePrisma(txStale),
        makeEventClient({ sessionRevision: 1 }),
        makePublisher(),
        new MockPaymentProvider(),
      ).payOrder(USER_ID, ORDER_ID, 'SUCCESS'),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_REVISION_MISMATCH,
    });
    expect(txStale.payment.create).not.toHaveBeenCalled();

    // Cancelled/completed session tombstone (sales_closed = true) rejects stale context even when revision matches
    const dbNow = new Date('2027-01-02T10:00:00.000Z');
    const expiresAt = new Date('2027-01-02T10:10:00.000Z');
    const txClosed = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          {
            session_id: SESSION_ID,
            accepted_revision: 1,
            active_gate_operation_id: null,
            active_gate_fencing_token: null,
            active_gate_acquired_at: null,
            last_synced_operation_id: null,
            last_released_operation_id: null,
            last_released_fencing_token: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: ORDER_ID,
            tenant_id: TENANT_ID,
            user_id: USER_ID,
            session_id: SESSION_ID,
            event_id: EVENT_ID,
            event_title: 'Rock Fest',
            event_category: 'CONCERT',
            total_amount: 500000n,
            status: 'PENDING_PAYMENT',
            expires_at: expiresAt,
          },
        ])
        .mockResolvedValueOnce([{ db_now: dbNow }])
        .mockResolvedValueOnce([{ has_closed: true }])
        .mockResolvedValueOnce([{ id: ORDER_ID, status: 'PENDING_PAYMENT' }]),
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      payment: {
        create: jest.fn(),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
      sessionSeat: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    await expect(
      new PaymentsService(
        basePrisma(txClosed),
        makeEventClient({ sessionRevision: 1 }),
        makePublisher(),
        new MockPaymentProvider(),
      ).payOrder(USER_ID, ORDER_ID, 'SUCCESS'),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SALES_CLOSED,
    });
    expect(txClosed.payment.create).not.toHaveBeenCalled();
  });
});

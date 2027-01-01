import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { OrderStatus, PaymentStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import type { EventManagementClientService } from '../../src/event-management-client/event-management-client.service.js';
import type { IdentityClientService } from '../../src/identity-client/identity-client.service.js';
import {
  buildDashboardAnalyticsFromRows,
  selectCanonicalPaidOrders,
} from '../../src/orders/dashboard-analytics.service.js';
import { DashboardGroupBy } from '../../src/orders/dto/dashboard-analytics.dto.js';
import { OrdersService } from '../../src/orders/orders.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const SEAT_1 = '55555555-5555-4555-8555-555555555555';
const ORDER_ID = '66666666-6666-4666-8666-666666666666';

function makeEventClient(overrides: Record<string, unknown> = {}) {
  return {
    getSessionTicketingContext: jest.fn(async () => ({
      sessionId: SESSION_ID,
      eventId: EVENT_ID,
      tenantId: TENANT_ID,
      eventTitle: 'Jazz Night',
      eventCategory: 'CONCERT',
      ticketPrice: '9007199254740993',
      eventStatus: 'PUBLISHED',
      sessionStatus: 'SCHEDULED',
      eventPendingOperation: null,
      sessionPendingOperation: null,
      salesEligible: true,
      venueId: '77777777-7777-4777-8777-777777777777',
      venueName: 'Blue Note',
      venueCity: 'Tehran',
      timeSlotId: '88888888-8888-4888-8888-888888888888',
      slotDate: '2026-12-31',
      startTime: '20:00',
      endTime: '22:00',
      ...overrides,
    })),
  } as unknown as EventManagementClientService;
}

function makeIdentityClient() {
  return {
    batchLookupUsers: jest.fn(async () => new Map<string, string>()),
  } as unknown as IdentityClientService;
}

describe('OrdersService', () => {
  it('reserves seats using DB clock 10-minute TTL and exact BigInt totals', async () => {
    const dbNow = new Date('2026-12-28T10:00:00.000Z');
    const dbExpiresAt = new Date('2026-12-28T10:10:00.000Z');

    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([{ db_now: dbNow, db_expires_at: dbExpiresAt }])
        .mockResolvedValueOnce([{ total_rows: 1n, closed_rows: 0n }])
        .mockResolvedValueOnce([
          { id: 'ss-1', seat_id: SEAT_1, status: 'AVAILABLE', sales_closed: false },
        ]),
      order: {
        findMany: jest.fn(async () => []),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: ORDER_ID,
          ...data,
        })),
        findUniqueOrThrow: jest.fn(async () => ({
          id: ORDER_ID,
          tenantId: TENANT_ID,
          userId: USER_ID,
          sessionId: SESSION_ID,
          eventId: EVENT_ID,
          eventTitle: 'Jazz Night',
          eventCategory: 'CONCERT',
          venueCitySnapshot: 'Tehran',
          totalAmount: 9007199254740993n,
          status: 'PENDING_PAYMENT',
          createdAt: dbNow,
          updatedAt: dbNow,
          expiresAt: dbExpiresAt,
          items: [
            {
              id: 'oi-1',
              sessionSeatId: 'ss-1',
              unitPrice: 9007199254740993n,
              sessionSeat: {
                id: 'ss-1',
                seatId: SEAT_1,
                rowLabelSnapshot: 'A',
                seatNumberSnapshot: 1,
                status: 'RESERVED',
              },
            },
          ],
          payments: [],
        })),
      },
      orderItem: { createMany: jest.fn(async () => ({ count: 1 })) },
      sessionSeat: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };

    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;

    const order = await new OrdersService(
      prisma,
      makeEventClient(),
      makeIdentityClient(),
    ).createOrder(USER_ID, {
      sessionId: SESSION_ID,
      seatIds: [SEAT_1],
    });

    expect(order.totalAmount).toBe('9007199254740993');
    expect(order.venueCitySnapshot).toBe('Tehran');
    expect(order.expiresAt).toBe(dbExpiresAt.toISOString());
    expect(order.status).toBe('PENDING_PAYMENT');
    expect(tx.sessionSeat.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['ss-1'] }, status: 'AVAILABLE', salesClosed: false },
      data: {
        status: 'RESERVED',
        reservedOrderId: ORDER_ID,
        reservedUntil: dbExpiresAt,
      },
    });
  });

  it('rejects ordering when session is not PUBLISHED/SCHEDULED or when sales are closed', async () => {
    const prismaNoTx = { $transaction: jest.fn() } as unknown as PrismaService;
    await expect(
      new OrdersService(
        prismaNoTx,
        makeEventClient({ sessionStatus: 'CANCELLED' }),
        makeIdentityClient(),
      ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_NOT_SALEABLE,
    });
    expect(prismaNoTx.$transaction).not.toHaveBeenCalled();

    const txClosed = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          { db_now: new Date(), db_expires_at: new Date(Date.now() + 600_000) },
        ])
        .mockResolvedValueOnce([{ total_rows: 1n, closed_rows: 1n }]),
      order: { findMany: jest.fn(async () => []) },
    };
    const prismaClosed = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txClosed)),
    } as unknown as PrismaService;

    await expect(
      new OrdersService(
        prismaClosed,
        makeEventClient(),
        makeIdentityClient(),
      ).createOrder(USER_ID, {
        sessionId: SESSION_ID,
        seatIds: [SEAT_1],
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SALES_CLOSED,
    });
  });

  it('hides cross-tenant sessions from tenant sales summary', async () => {
    const service = new OrdersService(
      {} as unknown as PrismaService,
      makeEventClient({ tenantId: '99999999-9999-4999-8999-999999999999' }),
      makeIdentityClient(),
    );
    await expect(
      service.getTenantSessionSalesSummary(TENANT_ID, SESSION_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.SESSION_NOT_FOUND,
    });
  });

  it('fails closed when Event or Session has a pending lifecycle operation', async () => {
    const prismaNoTx = { $transaction: jest.fn() } as unknown as PrismaService;
    await expect(
      new OrdersService(
        prismaNoTx,
        makeEventClient({ eventPendingOperation: 'CANCEL', salesEligible: false }),
        makeIdentityClient(),
      ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_NOT_SALEABLE,
    });
    expect(prismaNoTx.$transaction).not.toHaveBeenCalled();
  });
});

describe('Dashboard analytics helpers', () => {
  it('deduplicates retry payments per paid order and uses Payment.paidAt', () => {
    const orderCreatedAt = new Date('2026-12-30T20:00:00.000Z');
    const failedAt = new Date('2026-12-30T20:02:00.000Z');
    const successPaidAt = new Date('2026-12-31T21:00:00.000Z'); // 2027-01-01 00:30 Asia/Tehran

    const canonical = selectCanonicalPaidOrders([
      {
        orderId: ORDER_ID,
        eventId: EVENT_ID,
        eventTitle: 'Jazz Night',
        eventCategory: 'CONCERT',
        sessionId: SESSION_ID,
        venueCitySnapshot: 'Tehran',
        totalAmount: 9007199254740993n,
        seatsCount: 2,
        orderCreatedAt,
        payments: [
          { status: PaymentStatus.FAILED, paidAt: failedAt },
          { status: PaymentStatus.SUCCESS, paidAt: successPaidAt },
        ],
      },
      {
        orderId: ORDER_ID,
        eventId: EVENT_ID,
        eventTitle: 'Jazz Night',
        eventCategory: 'CONCERT',
        sessionId: SESSION_ID,
        venueCitySnapshot: 'Tehran',
        totalAmount: 9007199254740993n,
        seatsCount: 2,
        orderCreatedAt,
        payments: [{ status: PaymentStatus.SUCCESS, paidAt: successPaidAt }],
      },
    ]);

    expect(canonical).toHaveLength(1);
    expect(canonical[0].paidAt).toEqual(successPaidAt);
    expect(canonical[0].totalAmount).toBe(9007199254740993n);
  });

  it('buckets revenue in Asia/Tehran with Saturday-start weeks, exact BigInt math, zero-sales events, and null city fallback', () => {
    const eventZero = '99999999-9999-4999-8999-999999999999';
    const order2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    // 2026-12-31T21:00:00Z is 2027-01-01 00:30 in Asia/Tehran (Friday) -> Saturday week starts 2026-12-26
    const tehranFriday = new Date('2026-12-31T21:00:00.000Z');
    // 2027-01-01T21:00:00Z is 2027-01-02 00:30 in Asia/Tehran (Saturday) -> Saturday week starts 2027-01-02
    const tehranSaturday = new Date('2027-01-01T21:00:00.000Z');

    const result = buildDashboardAnalyticsFromRows({
      from: '2027-01-01',
      to: '2027-01-05',
      groupBy: DashboardGroupBy.WEEK,
      canonicalPaidOrders: [
        {
          orderId: ORDER_ID,
          eventId: EVENT_ID,
          eventTitle: 'Jazz Night',
          eventCategory: 'CONCERT',
          sessionId: SESSION_ID,
          venueCitySnapshot: 'Tehran',
          totalAmount: 9007199254740993n,
          seatsCount: 2,
          paidAt: tehranFriday,
        },
        {
          orderId: order2,
          eventId: EVENT_ID,
          eventTitle: 'Jazz Night',
          eventCategory: 'CONCERT',
          sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          venueCitySnapshot: null,
          totalAmount: 7n,
          seatsCount: 1,
          paidAt: tehranSaturday,
        },
      ],
      ordersByStatus: {
        [OrderStatus.PENDING_PAYMENT]: 0,
        [OrderStatus.PAID]: 2,
        [OrderStatus.PAYMENT_FAILED]: 0,
        [OrderStatus.EXPIRED]: 0,
      },
      tenantEvents: [
        { id: EVENT_ID, title: 'Jazz Night', category: 'CONCERT', status: 'PUBLISHED' },
        { id: eventZero, title: 'Zero Sales Expo', category: 'EXHIBITION', status: 'PUBLISHED' },
      ],
      sessionMetadataMap: new Map(),
      sessionCapacityRows: [],
      recentOrders: [],
    });

    expect(result.timezone).toBe('Asia/Tehran');
    expect(result.summary.grossRevenue).toBe('9007199254741000');
    expect(result.summary.paidOrdersCount).toBe(2);
    expect(result.summary.soldSeatsCount).toBe(3);
    expect(result.series.map((s) => s.period)).toEqual(['2026-12-26', '2027-01-02']);
    expect(result.salesByCity).toEqual([
      { city: 'Tehran', revenue: '9007199254740993', ordersCount: 1, seatsSold: 2 },
      { city: null, revenue: '7', ordersCount: 1, seatsSold: 1 },
    ]);
    expect(result.eventPerformance.find((e) => e.eventId === eventZero)).toEqual({
      eventId: eventZero,
      eventTitle: 'Zero Sales Expo',
      eventCategory: 'EXHIBITION',
      eventStatus: 'PUBLISHED',
      revenue: '0',
      ordersCount: 0,
      seatsSold: 0,
    });
  });
});

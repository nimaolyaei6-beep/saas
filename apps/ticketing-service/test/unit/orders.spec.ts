import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { OrderStatus, PaymentStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import type { EventManagementClientService } from '../../src/event-management-client/event-management-client.service.js';
import type { IdentityClientService } from '../../src/identity-client/identity-client.service.js';
import {
  DashboardAnalyticsService,
  buildDashboardAnalyticsFromRows,
  selectCanonicalPaidOrders,
} from '../../src/orders/dashboard-analytics.service.js';
import { DashboardGroupBy } from '../../src/orders/dto/dashboard-analytics.dto.js';
import {
  OrdersService,
  serializeOrganizerOrderDetail,
} from '../../src/orders/orders.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_2 = '12121212-1212-4121-8121-121212121212';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_TENANT_ID = '99999999-9999-4999-8999-999999999999';
const EVENT_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const SESSION_2 = '45454545-4545-4454-8454-454545454545';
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
      sessionRevision: 1,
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
    getBatchSessionMetadata: jest.fn(async () => new Map()),
    listTenantSessionsByDateRange: jest.fn(async () => []),
    listTenantEventsForAnalytics: jest.fn(async () => []),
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
      makeEventClient({ tenantId: OTHER_TENANT_ID }),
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

  it('rejects reservation under advisory lock when update gate is active, control is missing/invalid, or fetched revision is stale', async () => {
    const makeControlTx = (controlRow: Record<string, unknown> | null) => ({
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce(controlRow ? [controlRow] : []),
      order: { findMany: jest.fn(), create: jest.fn() },
    });

    // Missing control row -> fail closed
    const txMissing = makeControlTx(null);
    await expect(
      new OrdersService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txMissing)) } as unknown as PrismaService,
        makeEventClient({ sessionRevision: 1 }),
        makeIdentityClient(),
      ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_NOT_SALEABLE,
    });
    expect(txMissing.order.create).not.toHaveBeenCalled();

    // Active update gate -> 409 SESSION_NOT_SALEABLE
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
      new OrdersService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txGated)) } as unknown as PrismaService,
        makeEventClient({ sessionRevision: 1 }),
        makeIdentityClient(),
      ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_NOT_SALEABLE,
    });
    expect(txGated.order.create).not.toHaveBeenCalled();

    // Invalid accepted_revision (< 1) -> fail closed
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
      new OrdersService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txInvalid)) } as unknown as PrismaService,
        makeEventClient({ sessionRevision: 1 }),
        makeIdentityClient(),
      ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_NOT_SALEABLE,
    });

    // Stale preflight revision R=1 when control accepted_revision=2 -> 409 SESSION_REVISION_MISMATCH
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
      new OrdersService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txStale)) } as unknown as PrismaService,
        makeEventClient({ sessionRevision: 1 }),
        makeIdentityClient(),
      ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_REVISION_MISMATCH,
    });
    expect(txStale.order.create).not.toHaveBeenCalled();

    // Fresh preflight revision R+1=2 matching accepted_revision=2 -> succeeds
    const dbNow = new Date('2027-01-02T10:00:00.000Z');
    const dbExpiresAt = new Date('2027-01-02T10:10:00.000Z');
    const txFresh = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          {
            session_id: SESSION_ID,
            accepted_revision: 2,
            active_gate_operation_id: null,
            active_gate_fencing_token: null,
            active_gate_acquired_at: null,
            last_synced_operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            last_released_operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            last_released_fencing_token: 1,
          },
        ])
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
          items: [],
          payments: [],
        })),
      },
      orderItem: { createMany: jest.fn(async () => ({ count: 1 })) },
      sessionSeat: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const created = await new OrdersService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txFresh)) } as unknown as PrismaService,
      makeEventClient({ sessionRevision: 2 }),
      makeIdentityClient(),
    ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] });
    expect(created.status).toBe('PENDING_PAYMENT');
  });

  it('rejects ordering on SOLD or actively RESERVED seats and blocks stale preflight after cancellation/completion tombstone', async () => {
    const dbNow = new Date('2027-01-02T10:00:00.000Z');
    const dbExpiresAt = new Date('2027-01-02T10:10:00.000Z');
    const baseControl = {
      session_id: SESSION_ID,
      accepted_revision: 1,
      active_gate_operation_id: null,
      active_gate_fencing_token: null,
      active_gate_acquired_at: null,
      last_synced_operation_id: null,
      last_released_operation_id: null,
      last_released_fencing_token: null,
    };

    // Stale preflight context matching accepted_revision still blocked when sales_closed tombstone exists
    const txTombstone = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([baseControl])
        .mockResolvedValueOnce([{ db_now: dbNow, db_expires_at: dbExpiresAt }])
        .mockResolvedValueOnce([{ total_rows: 1n, closed_rows: 1n }]),
      order: { findMany: jest.fn(async () => []), create: jest.fn() },
    };
    await expect(
      new OrdersService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txTombstone)) } as unknown as PrismaService,
        makeEventClient({ sessionRevision: 1 }),
        makeIdentityClient(),
      ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SALES_CLOSED,
    });
    expect(txTombstone.order.create).not.toHaveBeenCalled();

    // SOLD seat and active RESERVED seat cannot be reserved
    for (const status of ['SOLD', 'RESERVED'] as const) {
      const txUnavailableSeat = {
        $queryRaw: jest
          .fn<() => Promise<unknown>>()
          .mockResolvedValueOnce([{ locked: '' }])
          .mockResolvedValueOnce([baseControl])
          .mockResolvedValueOnce([{ db_now: dbNow, db_expires_at: dbExpiresAt }])
          .mockResolvedValueOnce([{ total_rows: 1n, closed_rows: 0n }])
          .mockResolvedValueOnce([
            { id: 'ss-1', seat_id: SEAT_1, status, sales_closed: false },
          ]),
        order: { findMany: jest.fn(async () => []), create: jest.fn() },
      };
      await expect(
        new OrdersService(
          { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txUnavailableSeat)) } as unknown as PrismaService,
          makeEventClient({ sessionRevision: 1 }),
          makeIdentityClient(),
        ).createOrder(USER_ID, { sessionId: SESSION_ID, seatIds: [SEAT_1] }),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
      });
      expect(txUnavailableSeat.order.create).not.toHaveBeenCalled();
    }
  });

  it('returns dedicated organizer order detail with venue/session metadata and excludes expiresAt/transactionRef/failureReason/phone', async () => {
    const createdAt = new Date('2027-01-01T10:00:00.000Z');
    const paidAt = new Date('2027-01-01T10:05:00.000Z');
    const expiresAt = new Date('2027-01-01T10:10:00.000Z');

    const orderRow = {
      id: ORDER_ID,
      tenantId: TENANT_ID,
      userId: USER_ID,
      sessionId: SESSION_ID,
      eventId: EVENT_ID,
      eventTitle: 'Jazz Night',
      eventCategory: 'CONCERT',
      venueCitySnapshot: 'Shiraz',
      totalAmount: 500000n,
      status: OrderStatus.PAID,
      createdAt,
      updatedAt: paidAt,
      expiresAt,
      items: [
        {
          id: 'oi-1',
          sessionSeatId: 'ss-1',
          unitPrice: 500000n,
          sessionSeat: {
            id: 'ss-1',
            seatId: SEAT_1,
            rowLabelSnapshot: 'B',
            seatNumberSnapshot: 7,
            status: 'SOLD',
          },
        },
      ],
      payments: [
        {
          id: 'pay-2',
          amount: 500000n,
          status: PaymentStatus.SUCCESS,
          transactionRef: 'TX-SECRET-123',
          failureReason: null,
          createdAt: paidAt,
          paidAt,
        },
        {
          id: 'pay-1',
          amount: 500000n,
          status: PaymentStatus.FAILED,
          transactionRef: 'TX-FAIL-001',
          failureReason: 'INSUFFICIENT_FUNDS',
          createdAt,
          paidAt: null,
        },
      ],
    };

    const prisma = {
      order: { findFirst: jest.fn(async () => orderRow) },
    } as unknown as PrismaService;
    const identityClient = {
      batchLookupUsers: jest.fn(async () => new Map([[USER_ID, 'Sara Ahmadi']])),
    } as unknown as IdentityClientService;
    const eventClient = {
      getBatchSessionMetadata: jest.fn(
        async () =>
          new Map([
            [
              SESSION_ID,
              {
                sessionId: SESSION_ID,
                eventId: EVENT_ID,
                tenantId: TENANT_ID,
                eventTitle: 'Jazz Night',
                eventCategory: 'CONCERT',
                eventStatus: 'PUBLISHED',
                sessionStatus: 'SCHEDULED',
                salesStartAt: null,
                venueId: '77777777-7777-4777-8777-777777777777',
                venueName: 'Hafez Hall',
                venueCity: 'Tehran', // Must NOT overwrite snapshot city Shiraz
                timeSlotId: '88888888-8888-4888-8888-888888888888',
                slotDate: '2027-01-10',
                startTime: '18:00',
                endTime: '20:00',
              },
            ],
          ]),
      ),
    } as unknown as EventManagementClientService;

    const detail = await new OrdersService(
      prisma,
      eventClient,
      identityClient,
    ).getTenantOrderDetail(TENANT_ID, ORDER_ID);

    expect(detail).toEqual({
      id: ORDER_ID,
      createdAt: createdAt.toISOString(),
      buyerFullName: 'Sara Ahmadi',
      eventTitle: 'Jazz Night',
      city: 'Shiraz',
      venueName: 'Hafez Hall',
      slotDate: '2027-01-10',
      startTime: '18:00',
      endTime: '20:00',
      items: [
        {
          id: 'oi-1',
          sessionSeatId: 'ss-1',
          seatId: SEAT_1,
          rowLabel: 'B',
          seatNumber: 7,
          unitPrice: '500000',
        },
      ],
      totalAmount: '500000',
      status: OrderStatus.PAID,
      paymentStatus: PaymentStatus.SUCCESS,
      paidAt: paidAt.toISOString(),
    });
    expect('expiresAt' in detail).toBe(false);
    expect('payments' in detail).toBe(false);
    expect('transactionRef' in detail).toBe(false);
    expect('failureReason' in detail).toBe(false);
    expect('phone' in detail).toBe(false);
    expect('buyerPhone' in detail).toBe(false);

    // Null city snapshot must stay null even when current venue metadata has a city
    const nullCityDetail = serializeOrganizerOrderDetail(
      { ...orderRow, venueCitySnapshot: null } as never,
      'Sara Ahmadi',
      null,
    );
    expect(nullCityDetail.city).toBeNull();
    expect(nullCityDetail.venueName).toBeNull();
    expect(nullCityDetail.slotDate).toBeNull();
  });
});

describe('Dashboard analytics helpers', () => {
  it('deduplicates retry payments per paid order, excludes orders without valid SUCCESS paidAt, and uses latest SUCCESS paidAt', () => {
    const failedAt = new Date('2026-12-30T20:02:00.000Z');
    const earlierSuccessPaidAt = new Date('2026-12-31T20:40:00.000Z');
    const latestSuccessPaidAt = new Date('2026-12-31T21:00:00.000Z'); // 2027-01-01 00:30 Asia/Tehran

    const canonical = selectCanonicalPaidOrders([
      {
        orderId: ORDER_ID,
        userId: USER_ID,
        eventId: EVENT_ID,
        eventTitle: 'Jazz Night',
        eventCategory: 'CONCERT',
        sessionId: SESSION_ID,
        venueCitySnapshot: 'Tehran',
        totalAmount: 9007199254740993n,
        seatsCount: 2,
        payments: [
          { status: PaymentStatus.FAILED, paidAt: failedAt },
          { status: PaymentStatus.SUCCESS, paidAt: earlierSuccessPaidAt },
          { status: PaymentStatus.SUCCESS, paidAt: latestSuccessPaidAt },
        ],
      },
      {
        orderId: ORDER_ID,
        userId: USER_ID,
        eventId: EVENT_ID,
        eventTitle: 'Jazz Night',
        eventCategory: 'CONCERT',
        sessionId: SESSION_ID,
        venueCitySnapshot: 'Tehran',
        totalAmount: 9007199254740993n,
        seatsCount: 2,
        payments: [{ status: PaymentStatus.SUCCESS, paidAt: latestSuccessPaidAt }],
      },
      {
        // Order lacking SUCCESS payment paidAt MUST be excluded (no createdAt fallback)
        orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        userId: USER_2,
        eventId: EVENT_ID,
        eventTitle: 'Jazz Night',
        eventCategory: 'CONCERT',
        sessionId: SESSION_ID,
        venueCitySnapshot: 'Tehran',
        totalAmount: 1000n,
        seatsCount: 1,
        payments: [{ status: PaymentStatus.SUCCESS, paidAt: null }],
      },
    ]);

    expect(canonical).toHaveLength(1);
    expect(canonical[0].paidAt).toEqual(latestSuccessPaidAt);
    expect(canonical[0].userId).toBe(USER_ID);
    expect(canonical[0].totalAmount).toBe(9007199254740993n);
  });

  it('buckets revenue in Asia/Tehran (WEEK Saturday-start and YEAR), counts uniqueCustomers, avoids metadata city fallback, and includes session statuses', () => {
    const eventZero = '99999999-9999-4999-8999-999999999999';
    const order2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const order3 = 'abababab-abab-4aba-8aba-abababababab';
    // 2026-12-31T21:00:00Z is 2027-01-01 00:30 in Asia/Tehran (Friday) -> Saturday week starts 2026-12-26
    const tehranFriday = new Date('2026-12-31T21:00:00.000Z');
    // 2027-01-01T21:00:00Z is 2027-01-02 00:30 in Asia/Tehran (Saturday) -> Saturday week starts 2027-01-02
    const tehranSaturday = new Date('2027-01-01T21:00:00.000Z');

    const sessionMetadataMap = new Map([
      [
        SESSION_2,
        {
          sessionId: SESSION_2,
          eventId: EVENT_ID,
          tenantId: TENANT_ID,
          eventTitle: 'Jazz Night',
          eventCategory: 'CONCERT',
          eventStatus: 'PUBLISHED',
          sessionStatus: 'SCHEDULED',
          salesStartAt: null,
          venueId: '77777777-7777-4777-8777-777777777777',
          venueName: 'Main Hall',
          venueCity: 'Isfahan', // Must NOT be substituted when venueCitySnapshot is null
          timeSlotId: '88888888-8888-4888-8888-888888888888',
          slotDate: '2027-01-03',
          startTime: '18:00',
          endTime: '20:00',
        },
      ],
    ]);

    const result = buildDashboardAnalyticsFromRows({
      from: '2027-01-01',
      to: '2027-01-05',
      groupBy: DashboardGroupBy.WEEK,
      canonicalPaidOrders: [
        {
          orderId: ORDER_ID,
          userId: USER_ID,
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
          userId: USER_ID, // Same user as ORDER_ID
          eventId: EVENT_ID,
          eventTitle: 'Jazz Night',
          eventCategory: 'CONCERT',
          sessionId: SESSION_2,
          venueCitySnapshot: null,
          totalAmount: 7n,
          seatsCount: 1,
          paidAt: tehranSaturday,
        },
        {
          orderId: order3,
          userId: USER_2,
          eventId: EVENT_ID,
          eventTitle: 'Jazz Night',
          eventCategory: 'CONCERT',
          sessionId: SESSION_2,
          venueCitySnapshot: 'Tehran',
          totalAmount: 100n,
          seatsCount: 1,
          paidAt: tehranSaturday,
        },
      ],
      ordersByStatus: {
        [OrderStatus.PENDING_PAYMENT]: 0,
        [OrderStatus.PAID]: 3,
        [OrderStatus.PAYMENT_FAILED]: 0,
        [OrderStatus.EXPIRED]: 0,
      },
      tenantEvents: [
        { id: EVENT_ID, title: 'Jazz Night', category: 'CONCERT', status: 'PUBLISHED' },
        { id: eventZero, title: 'Zero Sales Expo', category: 'EXHIBITION', status: 'PUBLISHED' },
      ],
      sessionMetadataMap,
      sessionCapacityRows: [
        {
          sessionId: SESSION_2,
          totalSeats: 0,
          soldSeats: 0,
          activeReservedSeats: 0,
          availableSeats: 0,
        },
      ],
      recentOrders: [],
    });

    expect(result.timezone).toBe('Asia/Tehran');
    expect(result.range.weekStartsOn).toBe('SATURDAY');
    expect(result.summary.grossRevenue).toBe('9007199254741100');
    expect(result.summary.paidOrdersCount).toBe(3);
    expect(result.summary.soldSeatsCount).toBe(4);
    expect(result.summary.uniqueCustomers).toBe(2);
    expect(result.series.map((s) => s.period)).toEqual(['2026-12-26', '2027-01-02']);
    expect(result.salesByCity).toEqual([
      { city: 'Tehran', revenue: '9007199254741093', ordersCount: 2, seatsSold: 3 },
      { city: null, revenue: '7', ordersCount: 1, seatsSold: 1 },
    ]);
    expect(result.sessionCapacity).toEqual([
      {
        sessionId: SESSION_2,
        eventId: EVENT_ID,
        eventTitle: 'Jazz Night',
        eventStatus: 'PUBLISHED',
        sessionStatus: 'SCHEDULED',
        venueName: 'Main Hall',
        venueCity: 'Isfahan',
        slotDate: '2027-01-03',
        startTime: '18:00',
        endTime: '20:00',
        totalSeats: 0,
        soldSeats: 0,
        activeReservedSeats: 0,
        availableSeats: 0,
        occupancyPercent: 0,
      },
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

    const yearResult = buildDashboardAnalyticsFromRows({
      from: '2026-12-31',
      to: '2027-01-05',
      groupBy: DashboardGroupBy.YEAR,
      canonicalPaidOrders: [
        {
          orderId: ORDER_ID,
          userId: USER_ID,
          eventId: EVENT_ID,
          eventTitle: 'Jazz Night',
          eventCategory: 'CONCERT',
          sessionId: SESSION_ID,
          venueCitySnapshot: 'Tehran',
          totalAmount: 100n,
          seatsCount: 1,
          paidAt: tehranFriday, // 2027-01-01 in Asia/Tehran
        },
      ],
      ordersByStatus: {
        [OrderStatus.PENDING_PAYMENT]: 0,
        [OrderStatus.PAID]: 1,
        [OrderStatus.PAYMENT_FAILED]: 0,
        [OrderStatus.EXPIRED]: 0,
      },
      tenantEvents: [],
      sessionMetadataMap: new Map(),
      sessionCapacityRows: [],
      recentOrders: [],
    });
    expect(yearResult.series).toEqual([
      { period: '2027', revenue: '100', ordersCount: 1, seatsSold: 1 },
    ]);
  });

  it('filters paidWhere strictly by Payment.paidAt, ordersByStatus by Order.createdAt, and loads authoritative tenant sessions', async () => {
    const orderFindMany = jest.fn(async () => []);
    const orderGroupBy = jest.fn(async () => []);
    const prisma = {
      $transaction: jest.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
      order: {
        findMany: orderFindMany,
        groupBy: orderGroupBy,
      },
      $queryRaw: jest.fn(async () => []),
    } as unknown as PrismaService;

    const eventClient = {
      listTenantSessionsByDateRange: jest.fn(async () => [
        {
          sessionId: SESSION_2,
          eventId: EVENT_ID,
          tenantId: TENANT_ID,
          eventTitle: 'No Order Event',
          eventCategory: 'CONCERT',
          eventStatus: 'PUBLISHED',
          sessionStatus: 'SCHEDULED',
          salesStartAt: null,
          venueId: '77777777-7777-4777-8777-777777777777',
          venueName: 'Zero Hall',
          venueCity: 'Tabriz',
          timeSlotId: '88888888-8888-4888-8888-888888888888',
          slotDate: '2027-01-02',
          startTime: '14:00',
          endTime: '16:00',
        },
        {
          sessionId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          eventId: EVENT_ID,
          tenantId: OTHER_TENANT_ID, // Must be ignored
          eventTitle: 'Foreign Event',
          eventCategory: 'CONCERT',
          eventStatus: 'PUBLISHED',
          sessionStatus: 'SCHEDULED',
          salesStartAt: null,
          venueId: '77777777-7777-4777-8777-777777777777',
          venueName: 'Foreign Hall',
          venueCity: 'Mashhad',
          timeSlotId: '88888888-8888-4888-8888-888888888888',
          slotDate: '2027-01-02',
          startTime: '14:00',
          endTime: '16:00',
        },
      ]),
      getBatchSessionMetadata: jest.fn(async () => new Map()),
      listTenantEventsForAnalytics: jest.fn(async () => []),
    } as unknown as EventManagementClientService;

    const service = new DashboardAnalyticsService(prisma, eventClient, makeIdentityClient());
    const result = await service.getDashboardAnalytics(TENANT_ID, {
      from: '2027-01-01',
      to: '2027-01-05',
      groupBy: DashboardGroupBy.DAY,
    });

    const paidWhereArg = (orderFindMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect('OR' in paidWhereArg).toBe(false);
    expect(paidWhereArg.payments).toEqual({
      some: {
        status: PaymentStatus.SUCCESS,
        paidAt: expect.objectContaining({ gte: expect.any(Date), lt: expect.any(Date) }),
      },
    });

    const statusWhereArg = (orderGroupBy.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(statusWhereArg.createdAt).toEqual({
      gte: expect.any(Date),
      lt: expect.any(Date),
    });

    expect(eventClient.listTenantSessionsByDateRange).toHaveBeenCalledWith(
      TENANT_ID,
      '2027-01-01',
      '2027-01-05',
      undefined,
    );
    expect(result.sessionCapacity).toHaveLength(1);
    expect(result.sessionCapacity[0]).toMatchObject({
      sessionId: SESSION_2,
      eventStatus: 'PUBLISHED',
      sessionStatus: 'SCHEDULED',
      totalSeats: 0,
      soldSeats: 0,
      activeReservedSeats: 0,
      availableSeats: 0,
      occupancyPercent: 0,
    });
  });

  it('excludes sales_closed = true seats from dashboard available_seats SQL and preserves Cases 1-6 capacity and occupancy semantics', async () => {
    const nowMs = Date.parse('2027-01-02T12:00:00.000Z');
    const capturedSql: string[] = [];

    // Evaluate a seat row using the exact SQL FILTER predicates verified below
    const evaluateSeatCapacitySql = (
      rows: Array<{
        status: 'AVAILABLE' | 'RESERVED' | 'SOLD';
        salesClosed: boolean;
        reservedUntil: Date | null;
      }>,
    ) => {
      const totalSeats = rows.length;
      const soldSeats = rows.filter((r) => r.status === 'SOLD').length;
      const activeReservedSeats = rows.filter(
        (r) =>
          r.status === 'RESERVED' &&
          (r.reservedUntil === null || r.reservedUntil.getTime() > nowMs),
      ).length;
      const availableSeats = rows.filter(
        (r) =>
          r.salesClosed === false &&
          (r.status === 'AVAILABLE' ||
            (r.status === 'RESERVED' &&
              r.reservedUntil !== null &&
              r.reservedUntil.getTime() <= nowMs)),
      ).length;
      return { totalSeats, soldSeats, activeReservedSeats, availableSeats };
    };

    const queryRaw = jest.fn(async (strings: TemplateStringsArray, ..._values: unknown[]) => {
      const sql = strings.join(' ? ').replace(/\s+/g, ' ').trim();
      capturedSql.push(sql);
      const mixed = evaluateSeatCapacitySql([
        // Case 1: Normal AVAILABLE (sales_closed = false)
        { status: 'AVAILABLE', salesClosed: false, reservedUntil: null },
        // Case 2: Sales-closed AVAILABLE (sales_closed = true)
        { status: 'AVAILABLE', salesClosed: true, reservedUntil: null },
        // Case 3: SOLD (closed and open)
        { status: 'SOLD', salesClosed: false, reservedUntil: null },
        { status: 'SOLD', salesClosed: true, reservedUntil: null },
        // Case 4: Active RESERVED
        {
          status: 'RESERVED',
          salesClosed: false,
          reservedUntil: new Date(nowMs + 5 * 60_000),
        },
        // Case 5a: Expired RESERVED (open)
        {
          status: 'RESERVED',
          salesClosed: false,
          reservedUntil: new Date(nowMs - 5 * 60_000),
        },
        // Case 5b: Expired RESERVED (sales_closed = true)
        {
          status: 'RESERVED',
          salesClosed: true,
          reservedUntil: new Date(nowMs - 5 * 60_000),
        },
        // Case 6: Invalid RESERVED with NULL reserved_until (must be treated as active/unavailable)
        {
          status: 'RESERVED',
          salesClosed: false,
          reservedUntil: null,
        },
      ]);
      return [
        {
          session_id: SESSION_2,
          total_seats: BigInt(mixed.totalSeats),
          sold_seats: BigInt(mixed.soldSeats),
          active_reserved_seats: BigInt(mixed.activeReservedSeats),
          available_seats: BigInt(mixed.availableSeats),
        },
      ];
    });

    const prisma = {
      $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
      $queryRaw: queryRaw,
      order: {
        findMany: jest.fn(async () => []),
        groupBy: jest.fn(async () => []),
      },
    } as unknown as PrismaService;

    const eventClient = {
      listTenantSessionsByDateRange: jest.fn(async () => [
        {
          sessionId: SESSION_2,
          eventId: EVENT_ID,
          tenantId: TENANT_ID,
          eventTitle: 'Closed & Open Mix',
          eventCategory: 'CONCERT',
          eventStatus: 'PUBLISHED',
          sessionStatus: 'CANCELLED',
          salesStartAt: null,
          venueId: '77777777-7777-4777-8777-777777777777',
          venueName: 'Main Hall',
          venueCity: 'Tehran',
          timeSlotId: '88888888-8888-4888-8888-888888888888',
          slotDate: '2027-01-02',
          startTime: '18:00',
          endTime: '20:00',
        },
      ]),
      getBatchSessionMetadata: jest.fn(async () => new Map()),
      listTenantEventsForAnalytics: jest.fn(async () => []),
    } as unknown as EventManagementClientService;

    const service = new DashboardAnalyticsService(prisma, eventClient, makeIdentityClient());
    const result = await service.getDashboardAnalytics(TENANT_ID, {
      from: '2027-01-01',
      to: '2027-01-05',
      groupBy: DashboardGroupBy.DAY,
    });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    const sql = capturedSql[0] ?? '';
    expect(sql).toContain('COUNT(*)::bigint AS total_seats');
    expect(sql).toContain("COUNT(*) FILTER (WHERE status = 'SOLD')::bigint AS sold_seats");
    expect(sql).toContain(
      "COUNT(*) FILTER ( WHERE status = 'RESERVED' AND (reserved_until IS NULL OR reserved_until > NOW()) )::bigint AS active_reserved_seats",
    );
    expect(sql).toContain(
      "COUNT(*) FILTER ( WHERE sales_closed = false AND ( status = 'AVAILABLE' OR (status = 'RESERVED' AND reserved_until IS NOT NULL AND reserved_until <= NOW()) ) )::bigint AS available_seats",
    );
    expect(sql).not.toContain('reserved_until IS NULL OR reserved_until <=');

    // Individual case assertions
    expect(
      evaluateSeatCapacitySql([
        { status: 'AVAILABLE', salesClosed: false, reservedUntil: null },
      ]),
    ).toEqual({ totalSeats: 1, soldSeats: 0, activeReservedSeats: 0, availableSeats: 1 });
    expect(
      evaluateSeatCapacitySql([
        { status: 'AVAILABLE', salesClosed: true, reservedUntil: null },
      ]),
    ).toEqual({ totalSeats: 1, soldSeats: 0, activeReservedSeats: 0, availableSeats: 0 });
    expect(
      evaluateSeatCapacitySql([
        { status: 'SOLD', salesClosed: true, reservedUntil: null },
      ]),
    ).toEqual({ totalSeats: 1, soldSeats: 1, activeReservedSeats: 0, availableSeats: 0 });
    expect(
      evaluateSeatCapacitySql([
        {
          status: 'RESERVED',
          salesClosed: false,
          reservedUntil: new Date(nowMs + 60_000),
        },
      ]),
    ).toEqual({ totalSeats: 1, soldSeats: 0, activeReservedSeats: 1, availableSeats: 0 });
    expect(
      evaluateSeatCapacitySql([
        {
          status: 'RESERVED',
          salesClosed: false,
          reservedUntil: new Date(nowMs - 60_000),
        },
      ]),
    ).toEqual({ totalSeats: 1, soldSeats: 0, activeReservedSeats: 0, availableSeats: 1 });

    expect(
      evaluateSeatCapacitySql([
        {
          status: 'RESERVED',
          salesClosed: false,
          reservedUntil: null,
        },
      ]),
    ).toEqual({ totalSeats: 1, soldSeats: 0, activeReservedSeats: 1, availableSeats: 0 });

    // Mixed inventory case via DashboardAnalyticsService
    expect(result.sessionCapacity).toHaveLength(1);
    expect(result.sessionCapacity[0]).toMatchObject({
      sessionId: SESSION_2,
      eventStatus: 'PUBLISHED',
      sessionStatus: 'CANCELLED',
      totalSeats: 8,
      soldSeats: 2,
      activeReservedSeats: 2,
      availableSeats: 2,
      occupancyPercent: Number(((2 / 8) * 100).toFixed(2)),
    });
  });
});


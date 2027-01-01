import { randomUUID } from 'node:crypto';
import { jest } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import type { EventManagementClientService } from '../../src/event-management-client/event-management-client.service.js';
import type { IdentityClientService } from '../../src/identity-client/identity-client.service.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { MockPaymentProvider } from '../../src/payments/payment-provider.interface.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { OrderPaidPublisherService } from '../../src/rabbitmq/order-paid-publisher.service.js';
import { ReservationExpirationService } from '../../src/reservation-expiration/reservation-expiration.service.js';
import { SessionSeatsService } from '../../src/session-seats/session-seats.service.js';
import {
  createTicketingTestPrismaClient,
  resetTicketingDatabase,
} from '../helpers/test-db.js';

const hasTestDb = Boolean(process.env.TICKETING_DATABASE_URL?.trim());
const describeIfDb = hasTestDb ? describe : describe.skip;

/**
 * PostgreSQL concurrency & integrity integration tests (with mocked peer Event Management client).
 *
 * NOTE (Test classification): This suite exercises real PostgreSQL row locking,
 * reservation expiration, payment state transitions, and tombstone protection inside
 * Ticketing Service. It mocks EventManagementClientService and therefore does NOT
 * perform real HTTP cross-service integration testing. For live HTTP multi-service
 * verification, run:
 *
 *   npm run test:integration:cross-service
 */
describeIfDb('Ticketing PostgreSQL concurrency & integrity (DB integration, mocked Event Management)', () => {
  const { prisma, pool } = createTicketingTestPrismaClient();
  const prismaService = prisma as unknown as PrismaService;

  const tenantId = randomUUID();
  const eventId = randomUUID();
  const sessionId = randomUUID();
  const seatId = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();

  const eventClient = {
    getSessionTicketingContext: jest.fn(async () => ({
      sessionId,
      eventId,
      tenantId,
      eventTitle: 'Concurrency Gala',
      eventCategory: 'CONCERT',
      ticketPrice: '9007199254740993',
      eventStatus: 'PUBLISHED',
      sessionStatus: 'SCHEDULED',
      eventPendingOperation: null,
      sessionPendingOperation: null,
      sessionRevision: 1,
      salesEligible: true,
      venueId: randomUUID(),
      venueName: 'Main Hall',
      timeSlotId: randomUUID(),
      slotDate: '2026-12-31',
      startTime: '19:00',
      endTime: '21:00',
    })),
  } as unknown as EventManagementClientService;

  const identityClient = {
    batchLookupUsers: jest.fn(async () => new Map<string, string>()),
  } as unknown as IdentityClientService;

  const sessionSeatsService = new SessionSeatsService(prismaService, eventClient);
  const ordersService = new OrdersService(prismaService, eventClient, identityClient);
  const publisher = new OrderPaidPublisherService(
    prismaService,
    { get: () => 'amqp://invalid:invalid@127.0.0.1:1' } as unknown as ConfigService<
      AppEnvConfig,
      true
    >,
  );
  const paymentsService = new PaymentsService(
    prismaService,
    eventClient,
    publisher,
    new MockPaymentProvider(),
  );
  const expirationService = new ReservationExpirationService(prismaService);

  beforeEach(async () => {
    await resetTicketingDatabase(prisma);
  });

  afterAll(async () => {
    await publisher.onModuleDestroy();
    await prisma.$disconnect();
    await pool.end();
  });

  it('prevents double-reservation under concurrent order creation and preserves BIGINT precision', async () => {
    await sessionSeatsService.syncInventory({
      sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
    });

    const results = await Promise.allSettled([
      ordersService.createOrder(userA, { sessionId, seatIds: [seatId] }),
      ordersService.createOrder(userB, { sessionId, seatIds: [seatId] }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    if (fulfilled[0].status === 'fulfilled') {
      expect(fulfilled[0].value.totalAmount).toBe('9007199254740993');
    }
  });

  it('prevents reopening a closed session tombstone on delayed syncInventory', async () => {
    await sessionSeatsService.closeSales({
      sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
      reason: 'EVENT_CANCELLED',
    });

    const syncResult = await sessionSeatsService.syncInventory({
      sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
    });

    expect(syncResult.sessions[0].status).toBe('CLOSED_SKIPPED');

    const seat = await prisma.sessionSeat.findUniqueOrThrow({
      where: { sessionId_seatId: { sessionId, seatId } },
    });
    expect(seat.salesClosed).toBe(true);
    expect(seat.status).toBe('AVAILABLE');
  });

  it('allows multiple payments rows per order_id (non-unique FK) while releasing seats on FAILED payment', async () => {
    await sessionSeatsService.syncInventory({
      sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
    });

    const order = await ordersService.createOrder(userA, { sessionId, seatIds: [seatId] });
    await expect(paymentsService.payOrder(userA, order.id, 'FAIL')).rejects.toThrow();

    // Add a second historical payment row to confirm DB allows non-unique payments.order_id.
    await prisma.payment.create({
      data: {
        orderId: order.id,
        amount: 9007199254740993n,
        status: 'FAILED',
        failureReason: 'SECOND_HISTORY_ROW',
      },
    });

    const paymentCount = await prisma.payment.count({ where: { orderId: order.id } });
    expect(paymentCount).toBe(2);

    const seat = await prisma.sessionSeat.findUniqueOrThrow({
      where: { sessionId_seatId: { sessionId, seatId } },
    });
    expect(seat.status).toBe('AVAILABLE');
    expect(seat.reservedOrderId).toBeNull();
  });

  it('expires overdue orders cleanly and races safely against payment', async () => {
    await sessionSeatsService.syncInventory({
      sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
    });

    const order = await ordersService.createOrder(userA, { sessionId, seatIds: [seatId] });
    await prisma.$executeRaw`
      UPDATE orders SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = ${order.id}::uuid
    `;

    const [payResult, expireResult] = await Promise.allSettled([
      paymentsService.payOrder(userA, order.id, 'SUCCESS'),
      expirationService.expireOverdueOrders(),
    ]);

    expect(payResult.status).toBe('rejected');
    expect(expireResult.status).toBe('fulfilled');

    const refreshed = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(refreshed.status).toBe('EXPIRED');

    const seat = await prisma.sessionSeat.findUniqueOrThrow({
      where: { sessionId_seatId: { sessionId, seatId } },
    });
    expect(seat.status).toBe('AVAILABLE');
    expect(seat.reservedOrderId).toBeNull();
  });
});

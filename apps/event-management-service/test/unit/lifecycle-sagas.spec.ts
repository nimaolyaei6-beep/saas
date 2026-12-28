import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { EventsService } from '../../src/events/events.service.js';
import { LifecycleReconciliationService } from '../../src/reconciliation/lifecycle-reconciliation.service.js';
import { SessionsService } from '../../src/sessions/sessions.service.js';
import { TicketingClientService } from '../../src/ticketing-client/ticketing-client.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID_2 = '44444444-4444-4444-8444-444444444444';
const VENUE_ID = '55555555-5555-4555-8555-555555555555';
const SLOT_ID = '66666666-6666-4666-8666-666666666666';
const SEAT_ID = '77777777-7777-4777-8777-777777777777';

const activeContext = {
  tenantId: TENANT_ID,
  membershipRole: 'OWNER' as const,
  subscriptionId: 'sub-1',
  subscriptionStatus: 'ACTIVE' as const,
  subscriptionEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
  planId: 'plan-1',
  planName: 'Basic',
  maxActiveEvents: 5,
  maxCampaignsPerMonth: 100,
};

function makeClosePayload(sessionIds: string[]) {
  return {
    sessionIds,
    closedSeatRows: sessionIds.length,
    tombstonesInserted: 0,
    expiredOrders: 0,
    releasedSeats: 0,
    failedPendingPayments: 0,
  };
}

describe('Event Management saga fencing & strict client checks', () => {
  it('strictly rejects duplicate, unexpected extra, and omitted sessionIds in parseAndValidateCloseResponse', () => {
    const client = new TicketingClientService(
      {} as unknown as ConfigService<AppEnvConfig, true>,
    );
    const parse = (data: Record<string, unknown>, expected: string[]) =>
      (
        client as unknown as {
          parseAndValidateCloseResponse: (
            d: Record<string, unknown>,
            e: Set<string>,
            b: number,
          ) => unknown;
        }
      ).parseAndValidateCloseResponse(data, new Set(expected), 1);

    expect(parse(makeClosePayload([SESSION_ID, SESSION_ID_2]), [SESSION_ID, SESSION_ID_2])).toEqual(
      makeClosePayload([SESSION_ID, SESSION_ID_2]),
    );
    expect(() => parse(makeClosePayload([SESSION_ID, SESSION_ID]), [SESSION_ID])).toThrow(
      /invalid sales closure result/i,
    );
    expect(() =>
      parse(makeClosePayload([SESSION_ID, SESSION_ID_2]), [SESSION_ID]),
    ).toThrow(/invalid sales closure result/i);
    expect(() =>
      parse(makeClosePayload([SESSION_ID]), [SESSION_ID, SESSION_ID_2]),
    ).toThrow(/incomplete sales closure result/i);
  });

  it('rejects duplicate PUBLISH or CANCEL when an active lease is held', async () => {
    const futureLease = new Date(Date.now() + 60_000);
    const ticketing = {
      syncSessionInventory: jest.fn(),
      assertAllSessionsSynced: jest.fn(),
      closeSessionSales: jest.fn(),
    } as unknown as TicketingClientService;

    const txPublishActive = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          {
            id: EVENT_ID,
            tenant_id: TENANT_ID,
            status: 'DRAFT',
            pending_operation: 'PUBLISH',
            pending_operation_attempts: 0,
            pending_operation_claim_token: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            pending_operation_lease_expires_at: futureLease,
          },
        ]),
    };

    await expect(
      new EventsService(
        {
          $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txPublishActive)),
        } as unknown as PrismaService,
        ticketing,
      ).publishEvent(TENANT_ID, EVENT_ID, activeContext),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });

    const txCancelActive = {
      $queryRaw: jest.fn(async () => [
        {
          id: EVENT_ID,
          tenant_id: TENANT_ID,
          status: 'PUBLISHED',
          pending_operation: 'CANCEL',
          pending_operation_attempts: 0,
          pending_operation_claim_token: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          pending_operation_lease_expires_at: futureLease,
        },
      ]),
    };

    await expect(
      new EventsService(
        {
          $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txCancelActive)),
        } as unknown as PrismaService,
        ticketing,
      ).cancelEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });
    expect(ticketing.syncSessionInventory).not.toHaveBeenCalled();
    expect(ticketing.closeSessionSales).not.toHaveBeenCalled();
  });

  it('prevents a stale PUBLISH worker from finalizing after CANCEL preemption', async () => {
    const ticketing = {
      syncSessionInventory: jest.fn(async () => ({
        sessions: [
          { sessionId: SESSION_ID, status: 'SYNCED', inserted: 1, updated: 0, deleted: 0, preserved: 0 },
        ],
        batchCount: 1,
      })),
      assertAllSessionsSynced: jest.fn(),
      closeSessionSales: jest.fn(),
    } as unknown as TicketingClientService;

    const tx1 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          {
            id: EVENT_ID,
            tenant_id: TENANT_ID,
            status: 'DRAFT',
            pending_operation: null,
            pending_operation_attempts: 0,
            pending_operation_claim_token: null,
            pending_operation_lease_expires_at: null,
          },
        ]),
      session: { findMany: jest.fn(async () => [{ id: SESSION_ID, venueId: VENUE_ID }]) },
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      event: {
        count: jest.fn(async () => 0),
        update: jest.fn(async () => ({})),
      },
    };
    const tx2Preempted = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          {
            id: EVENT_ID,
            tenant_id: TENANT_ID,
            status: 'DRAFT',
            pending_operation: 'CANCEL',
            pending_operation_attempts: 0,
            pending_operation_claim_token: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            pending_operation_lease_expires_at: new Date(Date.now() + 30_000),
          },
        ]),
      event: { update: jest.fn() },
    };

    const txs = [tx1, tx2Preempted];
    let idx = 0;
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txs[idx++])),
      $executeRaw: jest.fn(async () => 1),
    } as unknown as PrismaService;

    await expect(
      new EventsService(prisma, ticketing).publishEvent(TENANT_ID, EVENT_ID, activeContext),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });
    expect(tx2Preempted.event.update).not.toHaveBeenCalled();
  });

  it('throws 409 LIFECYCLE_OPERATION_PENDING instead of silently returning when INIT_INVENTORY ownership is lost', async () => {
    const ticketing = {
      syncSessionInventory: jest.fn(async () => ({
        sessions: [
          { sessionId: SESSION_ID, status: 'SYNCED', inserted: 1, updated: 0, deleted: 0, preserved: 0 },
        ],
        batchCount: 1,
      })),
      assertAllSessionsSynced: jest.fn(),
      closeSessionSales: jest.fn(),
      retireSessionInventory: jest.fn(),
    } as unknown as TicketingClientService;

    const tx1 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
        ])
        .mockResolvedValueOnce([{ id: SLOT_ID, is_active: true }]),
      seat: {
        count: jest.fn(async () => 1),
        findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]),
      },
      session: {
        create: jest.fn(async () => ({ id: SESSION_ID })),
      },
    };
    const tx2StaleOwner = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          {
            id: SESSION_ID,
            event_id: EVENT_ID,
            venue_id: VENUE_ID,
            time_slot_id: SLOT_ID,
            status: 'SCHEDULED',
            pending_operation: 'INIT_INVENTORY',
            pending_operation_attempts: 0,
            pending_operation_claim_token: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            pending_operation_lease_expires_at: new Date(Date.now() + 30_000),
          },
        ]),
      session: { update: jest.fn() },
    };

    const txs = [tx1, tx2StaleOwner];
    let idx = 0;
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txs[idx++])),
      $executeRaw: jest.fn(async () => 1),
    } as unknown as PrismaService;

    await expect(
      new SessionsService(prisma, ticketing).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '50000',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });
    expect(tx2StaleOwner.session.update).not.toHaveBeenCalled();
  });

  it('supports fenced lease renewal helpers and filters reconciliation by both retry and lease timestamps', async () => {
    const executeRaw = jest
      .fn<() => Promise<number>>()
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);
    const eventFindMany = jest.fn(async () => []);
    const sessionFindMany = jest.fn(async () => []);
    const prisma = {
      $executeRaw: executeRaw,
      event: { findMany: eventFindMany },
      session: { findMany: sessionFindMany },
    } as unknown as PrismaService;

    const eventsService = new EventsService(prisma, {} as unknown as TicketingClientService);
    const sessionsService = new SessionsService(prisma, {} as unknown as TicketingClientService);

    expect(
      await eventsService.renewEventClaimLease(EVENT_ID, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'PUBLISH'),
    ).toBe(true);
    expect(
      await sessionsService.renewSessionClaimLease(SESSION_ID, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'CANCEL'),
    ).toBe(false);

    const reconciler = new LifecycleReconciliationService(
      prisma,
      eventsService,
      sessionsService,
      { get: jest.fn(() => 'test') } as unknown as ConfigService<AppEnvConfig, true>,
    );
    await reconciler.reconcileDueOperations(10);

    expect(eventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          pendingOperation: { not: null },
          AND: expect.arrayContaining([
            expect.objectContaining({
              OR: expect.arrayContaining([
                { pendingOperationNextRetryAt: null },
                expect.objectContaining({ pendingOperationNextRetryAt: { lte: expect.any(Date) } }),
              ]),
            }),
            expect.objectContaining({
              OR: expect.arrayContaining([
                { pendingOperationLeaseExpiresAt: null },
                expect.objectContaining({ pendingOperationLeaseExpiresAt: { lte: expect.any(Date) } }),
              ]),
            }),
          ]),
        }),
      }),
    );

    expect(sessionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          pendingOperation: { not: null },
          event: { pendingOperation: null },
          AND: expect.arrayContaining([
            expect.objectContaining({
              OR: expect.arrayContaining([
                { pendingOperationLeaseExpiresAt: null },
                expect.objectContaining({ pendingOperationLeaseExpiresAt: { lte: expect.any(Date) } }),
              ]),
            }),
          ]),
        }),
      }),
    );
  });
});

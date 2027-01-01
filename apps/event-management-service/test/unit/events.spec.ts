import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import type { VerifiedTenantContext } from '../../src/auth/jwt.types.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { EventsService } from '../../src/events/events.service.js';
import type { PosterStorageService } from '../../src/events/poster-storage.service.js';
import type { TicketingClientService } from '../../src/ticketing-client/ticketing-client.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const VENUE_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const SEAT_ID = '66666666-6666-4666-8666-666666666666';

function makeSyncResult(
  sessionIds: string[] = [SESSION_ID],
  status: 'SYNCED' | 'CLOSED_SKIPPED' = 'SYNCED',
) {
  return {
    sessions: sessionIds.map((sessionId) => ({
      sessionId,
      status,
      inserted: status === 'SYNCED' ? 1 : 0,
      updated: 0,
      deleted: 0,
      preserved: status === 'CLOSED_SKIPPED' ? 1 : 0,
    })),
    batchCount: 1,
  };
}

function makeCloseResult(sessionIds: string[] = [SESSION_ID]) {
  return {
    sessionIds,
    closedSeatRows: sessionIds.length,
    tombstonesInserted: 0,
    expiredOrders: 0,
    releasedSeats: 0,
    failedPendingPayments: 0,
    batchCount: 1,
  };
}

function makeMockTicketingClient() {
  const syncSessionInventory = jest.fn(async (sessions: Array<{ sessionId: string }>) =>
    makeSyncResult(sessions.map((s) => s.sessionId)),
  );
  const assertAllSessionsSynced = jest.fn(
    (expectedIds: readonly string[], res: { sessions: Array<{ sessionId: string; status: string }> }) => {
      const byId = new Map(res.sessions.map((s) => [s.sessionId, s]));
      for (const id of expectedIds) {
        const entry = byId.get(id);
        if (!entry || entry.status !== 'SYNCED') {
          const err = new Error('CLOSED_SKIPPED') as Error & { status?: number; code?: string };
          err.status = HttpStatus.CONFLICT;
          err.code = ERROR_CODES.INVENTORY_SYNC_REJECTED;
          throw err;
        }
      }
    },
  );
  return {
    syncSessionInventory,
    assertAllSessionsSynced,
    closeSessionSales: jest.fn(async (sessions: Array<{ sessionId: string }>) =>
      makeCloseResult(sessions.map((s) => s.sessionId)),
    ),
    inspectSessionInventory: jest.fn(async (sessionId: string) => ({
      sessionId,
      totalSeats: 10,
      soldSeats: 0,
      activeReservedSeats: 0,
      availableSeats: 10,
    })),
    inspectSessionsInventoryBatch: jest.fn(async (sessionIds: readonly string[]) => ({
      sessions: sessionIds.map((sessionId) => ({
        sessionId,
        totalSeats: 10,
        soldSeats: 0,
        activeReservedSeats: 0,
        availableSeats: 10,
      })),
    })),
    retireSessionInventory: jest.fn(async () => undefined),
  } as unknown as TicketingClientService;
}

function makeMockPosterStorage() {
  return {
    savePoster: jest.fn(async () => ({
      posterKey: '00000000-0000-4000-8000-000000000001.png',
      contentType: 'image/png',
      posterUrl: '/api/v1/event-management/public/events/posters/00000000-0000-4000-8000-000000000001.png',
    })),
    readPoster: jest.fn(),
    deletePoster: jest.fn(async () => undefined),
    buildPublicPosterUrl: jest.fn((key: string | null | undefined) =>
      key ? `/api/v1/event-management/public/events/posters/${key}` : null,
    ),
  } as unknown as PosterStorageService;
}

const activeContext: VerifiedTenantContext = {
  tenantId: TENANT_ID,
  tenantStatus: 'ACTIVE',
  isMember: true,
  memberRole: 'OWNER',
  subscriptionStatus: 'ACTIVE',
  startsAt: null,
  endsAt: null,
  planId: 'p1',
  planName: 'Basic',
  maxActiveEvents: 2,
  maxCampaignsPerMonth: 100,
};

function makeEventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: EVENT_ID,
    tenantId: TENANT_ID,
    title: 'Sample Concert',
    description: null,
    category: 'CONCERT',
    status: 'DRAFT',
    pendingOperation: null,
    pendingOperationLastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    sessions: [],
    ...overrides,
  };
}

function makeLockedEventRow(
  status: string = 'DRAFT',
  pendingOperation: string | null = null,
  pendingOperationAttempts = 0,
  pendingOperationClaimToken: string | null = null,
  pendingOperationLeaseExpiresAt: Date | null = null,
) {
  return [
    {
      id: EVENT_ID,
      tenant_id: TENANT_ID,
      status,
      pending_operation: pendingOperation,
      pending_operation_attempts: pendingOperationAttempts,
      pending_operation_claim_token: pendingOperationClaimToken,
      pending_operation_lease_expires_at: pendingOperationLeaseExpiresAt,
    },
  ];
}

function makeMockPrisma(tx: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  return {
    $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    event: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => makeEventRow(data)),
      ...top,
    },
  } as unknown as PrismaService;
}

function makeSequentialPrisma(txs: Array<Record<string, unknown>>) {
  let idx = 0;
  return {
    $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => {
      const tx = txs[idx] ?? txs[txs.length - 1];
      idx += 1;
      return cb(tx);
    }),
  } as unknown as PrismaService;
}

describe('EventsService', () => {
  it('creates DRAFT events without checking quota and rejects invalid category', async () => {
    const service = new EventsService(
      makeMockPrisma(),
      makeMockTicketingClient(),
      makeMockPosterStorage(),
    );
    const created = await service.createEvent(TENANT_ID, {
      title: 'My Event',
      category: 'CONCERT',
    });
    expect(created.status).toBe('DRAFT');
    expect(created.pendingOperation).toBeNull();

    await expect(
      service.createEvent(TENANT_ID, {
        title: 'Bad',
        category: 'INVALID_CATEGORY' as never,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.INVALID_EVENT_CATEGORY,
    });
  });

  it('requires ACTIVE subscription and valid maxActiveEvents to publish', async () => {
    const service = new EventsService(
      makeMockPrisma(),
      makeMockTicketingClient(),
      makeMockPosterStorage(),
    );

    await expect(
      service.publishEvent(TENANT_ID, EVENT_ID, {
        ...activeContext,
        subscriptionStatus: 'EXPIRED',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.SUBSCRIPTION_INACTIVE,
    });

    await expect(
      service.publishEvent(TENANT_ID, EVENT_ID, {
        ...activeContext,
        maxActiveEvents: null,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.SUBSCRIPTION_INACTIVE,
    });
  });

  it('requires at least one SCHEDULED session before publishing', async () => {
    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce(makeLockedEventRow('DRAFT')),
      session: { findMany: jest.fn(async () => []) },
      event: { count: jest.fn(async () => 0), update: jest.fn() },
    };
    const service = new EventsService(
      makeMockPrisma(tx),
      makeMockTicketingClient(),
      makeMockPosterStorage(),
    );
    await expect(service.publishEvent(TENANT_ID, EVENT_ID, activeContext)).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.EVENT_NO_SCHEDULED_SESSIONS,
    });
  });

  it('enforces maxActiveEvents (counting pending PUBLISH events) and runs two-phase publish saga with zero HTTP inside open tx', async () => {
    const ticketingAtLimit = makeMockTicketingClient();
    const countMock = jest.fn(async () => 2);
    const txAtLimit = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce(makeLockedEventRow('DRAFT')),
      session: { findMany: jest.fn(async () => [{ id: SESSION_ID, venueId: VENUE_ID, revision: 1 }]) },
      event: { count: countMock, update: jest.fn() },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txAtLimit),
        ticketingAtLimit,
        makeMockPosterStorage(),
      ).publishEvent(
        TENANT_ID,
        EVENT_ID,
        activeContext,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.ACTIVE_EVENT_LIMIT_REACHED,
    });
    expect(countMock).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        id: { not: EVENT_ID },
        OR: [
          { status: 'PUBLISHED' },
          { status: 'DRAFT', pendingOperation: 'PUBLISH' },
        ],
      },
    });
    expect(ticketingAtLimit.syncSessionInventory).not.toHaveBeenCalled();

    const callOrder: string[] = [];
    let insideTx = false;
    const ticketingBelowLimit = {
      syncSessionInventory: jest.fn(async (sessions: Array<{ sessionId: string }>) => {
        expect(insideTx).toBe(false);
        callOrder.push('sync');
        return makeSyncResult(sessions.map((s) => s.sessionId));
      }),
      assertAllSessionsSynced: jest.fn(() => {
        expect(insideTx).toBe(false);
        callOrder.push('assertSynced');
      }),
      closeSessionSales: jest.fn(),
      retireSessionInventory: jest.fn(),
    } as unknown as TicketingClientService;

    let capturedClaimToken: string | null = null;
    const tx1 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce(makeLockedEventRow('DRAFT')),
      session: { findMany: jest.fn(async () => [{ id: SESSION_ID, venueId: VENUE_ID, revision: 3 }]) },
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      event: {
        count: jest.fn(async () => 1),
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedClaimToken = data.pendingOperationClaimToken ?? null;
          callOrder.push('tx1.markPendingPublish');
          return makeEventRow({ pendingOperation: 'PUBLISH' });
        }),
      },
    };
    const tx2 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockImplementationOnce(async () =>
          makeLockedEventRow('DRAFT', 'PUBLISH', 0, capturedClaimToken),
        ),
      event: {
        update: jest.fn(async () => {
          callOrder.push('tx2.finalizePublished');
          return makeEventRow({
            status: 'PUBLISHED',
            sessions: [{ sessionDate: new Date('2026-12-30') }],
          });
        }),
      },
    };
    let txIdx = 0;
    const txs = [tx1, tx2];
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => {
        insideTx = true;
        try {
          return await cb(txs[txIdx++]);
        } finally {
          insideTx = false;
        }
      }),
    } as unknown as PrismaService;

    const published = await new EventsService(
      prisma,
      ticketingBelowLimit,
      makeMockPosterStorage(),
    ).publishEvent(
      TENANT_ID,
      EVENT_ID,
      activeContext,
    );
    expect(published.status).toBe('PUBLISHED');
    expect(published.startsAtDate).toBe('2026-12-30');
    expect(callOrder).toEqual([
      'tx1.markPendingPublish',
      'sync',
      'assertSynced',
      'tx2.finalizePublished',
    ]);
    expect(ticketingBelowLimit.syncSessionInventory).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          sessionId: SESSION_ID,
          sessionRevision: 3,
        }),
      ],
      expect.anything(),
    );
  });

  it('keeps Event DRAFT with recorded failure when Ticketing returns CLOSED_SKIPPED during publish', async () => {
    const ticketing = makeMockTicketingClient();
    (ticketing.syncSessionInventory as jest.Mock<() => Promise<unknown>>).mockResolvedValueOnce(
      makeSyncResult([SESSION_ID], 'CLOSED_SKIPPED'),
    );

    let capturedClaimToken: string | null = null;
    const tx1 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce(makeLockedEventRow('DRAFT')),
      session: { findMany: jest.fn(async () => [{ id: SESSION_ID, venueId: VENUE_ID, revision: 1 }]) },
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      event: {
        count: jest.fn(async () => 0),
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedClaimToken = data.pendingOperationClaimToken ?? null;
          return makeEventRow({ pendingOperation: 'PUBLISH' });
        }),
      },
    };
    const recordFailureUpdate = jest.fn(async () => makeEventRow());
    const txRecordFailure = {
      $queryRaw: jest.fn(async () => [
        {
          pending_operation: 'PUBLISH',
          pending_operation_attempts: 0,
          pending_operation_claim_token: capturedClaimToken,
        },
      ]),
      event: { update: recordFailureUpdate },
    };

    await expect(
      new EventsService(
        makeSequentialPrisma([tx1, txRecordFailure]),
        ticketing,
        makeMockPosterStorage(),
      ).publishEvent(
        TENANT_ID,
        EVENT_ID,
        activeContext,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVENTORY_SYNC_REJECTED,
    });
    expect(recordFailureUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pendingOperationAttempts: 1,
        }),
      }),
    );
  });

  it('locks Event row on updateEvent and rejects editing non-DRAFT or pending events', async () => {
    const txPublished = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      event: { update: jest.fn() },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txPublished),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).updateEvent(TENANT_ID, EVENT_ID, {
        title: 'New Title',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.EVENT_NOT_EDITABLE,
    });

    const txPending = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('DRAFT', 'PUBLISH')),
      event: { update: jest.fn() },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txPending),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).updateEvent(TENANT_ID, EVENT_ID, {
        title: 'Blocked Title',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });
  });

  it('runs two-phase cancelEvent saga closing Ticketing outside tx before marking PUBLISHED event CANCELLED', async () => {
    const callOrder: string[] = [];
    let insideTx = false;
    const ticketingClient = {
      syncSessionInventory: jest.fn(),
      assertAllSessionsSynced: jest.fn(),
      closeSessionSales: jest.fn(async (sessions: Array<{ sessionId: string }>) => {
        expect(insideTx).toBe(false);
        callOrder.push('closeSales');
        return makeCloseResult(sessions.map((s) => s.sessionId));
      }),
      inspectSessionsInventoryBatch: jest.fn(async (sessionIds: readonly string[]) => {
        expect(insideTx).toBe(false);
        return {
          sessions: sessionIds.map((sessionId) => ({
            sessionId,
            totalSeats: 10,
            soldSeats: 0,
            activeReservedSeats: 0,
            availableSeats: 10,
          })),
        };
      }),
      retireSessionInventory: jest.fn(),
    } as unknown as TicketingClientService;

    let capturedClaimToken: string | null = null;
    const tx1 = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      session: {
        findMany: jest.fn(async () => [
          { id: SESSION_ID, venueId: VENUE_ID, pendingOperation: null },
        ]),
      },
      event: {
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedClaimToken = data.pendingOperationClaimToken ?? null;
          callOrder.push('tx1.markPendingCancel');
          return makeEventRow({ status: 'PUBLISHED', pendingOperation: 'CANCEL' });
        }),
      },
    };
    const tx2 = {
      $queryRaw: jest.fn(async () =>
        makeLockedEventRow('PUBLISHED', 'CANCEL', 0, capturedClaimToken),
      ),
      session: {
        updateMany: jest.fn(async () => {
          callOrder.push('tx2.session.updateMany');
          return { count: 2 };
        }),
        findMany: jest.fn(async () => [{ status: 'CANCELLED' }, { status: 'CANCELLED' }]),
      },
      event: {
        update: jest.fn(async ({ data }: { data: { status: string } }) => {
          callOrder.push('tx2.event.update');
          return makeEventRow({ status: data.status });
        }),
      },
    };
    let txIdx = 0;
    const txs = [tx1, tx2];
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => {
        insideTx = true;
        try {
          return await cb(txs[txIdx++]);
        } finally {
          insideTx = false;
        }
      }),
    } as unknown as PrismaService;

    const result = await new EventsService(
      prisma,
      ticketingClient,
      makeMockPosterStorage(),
    ).cancelEvent(
      TENANT_ID,
      EVENT_ID,
    );
    expect(result.status).toBe('CANCELLED');
    expect(callOrder).toEqual([
      'tx1.markPendingCancel',
      'closeSales',
      'tx2.session.updateMany',
      'tx2.event.update',
    ]);
    expect(tx2.session.updateMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, status: 'SCHEDULED' },
      data: expect.objectContaining({ status: 'CANCELLED', pendingOperation: null }),
    });
  });

  it('closes Ticketing safely when cancelling a DRAFT event that has a pending PUBLISH saga', async () => {
    const ticketingClient = makeMockTicketingClient();
    let capturedClaimToken: string | null = null;
    const tx1 = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('DRAFT', 'PUBLISH')),
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      session: {
        findMany: jest.fn(async () => [
          { id: SESSION_ID, venueId: VENUE_ID, pendingOperation: null },
        ]),
      },
      event: {
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedClaimToken = data.pendingOperationClaimToken ?? null;
          return makeEventRow({ status: 'DRAFT', pendingOperation: 'CANCEL' });
        }),
      },
    };
    const tx2 = {
      $queryRaw: jest.fn(async () =>
        makeLockedEventRow('DRAFT', 'CANCEL', 0, capturedClaimToken),
      ),
      session: {
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      event: {
        update: jest.fn(async ({ data }: { data: { status: string } }) =>
          makeEventRow({ status: data.status }),
        ),
      },
    };

    const result = await new EventsService(
      makeSequentialPrisma([tx1, tx2]),
      ticketingClient,
      makeMockPosterStorage(),
    ).cancelEvent(TENANT_ID, EVENT_ID);
    expect(result.status).toBe('CANCELLED');
    expect(ticketingClient.closeSessionSales).toHaveBeenCalledTimes(1);
  });

  it('preserves COMPLETED sessions and reconciles PUBLISHED event to COMPLETED when cancelling remaining SCHEDULED sessions', async () => {
    const ticketingClient = makeMockTicketingClient();
    let capturedClaimToken: string | null = null;
    const tx1 = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      session: {
        findMany: jest.fn(async () => [
          { id: SESSION_ID, venueId: VENUE_ID, pendingOperation: null },
        ]),
      },
      event: {
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedClaimToken = data.pendingOperationClaimToken ?? null;
          return makeEventRow({ status: 'PUBLISHED', pendingOperation: 'CANCEL' });
        }),
      },
    };
    const tx2 = {
      $queryRaw: jest.fn(async () =>
        makeLockedEventRow('PUBLISHED', 'CANCEL', 0, capturedClaimToken),
      ),
      session: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => [
          { status: 'COMPLETED' },
          { status: 'CANCELLED' },
          { status: 'CANCELLED' },
        ]),
      },
      event: {
        update: jest.fn(async ({ data }: { data: { status: string } }) =>
          makeEventRow({ status: data.status }),
        ),
      },
    };
    const result = await new EventsService(
      makeSequentialPrisma([tx1, tx2]),
      ticketingClient,
      makeMockPosterStorage(),
    ).cancelEvent(TENANT_ID, EVENT_ID);
    expect(result.status).toBe('COMPLETED');
    expect(ticketingClient.closeSessionSales).toHaveBeenCalledTimes(1);
  });

  it('makes completeEvent idempotent when already legitimately COMPLETED and rejects DRAFT/CANCELLED/pending', async () => {
    const txAlreadyCompleted = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('COMPLETED')),
      session: {
        findMany: jest.fn(async () => [{ status: 'COMPLETED' }, { status: 'CANCELLED' }]),
      },
      event: {
        findUniqueOrThrow: jest.fn(async () => makeEventRow({ status: 'COMPLETED' })),
        update: jest.fn(),
      },
    };
    const idempotent = await new EventsService(
      makeMockPrisma(txAlreadyCompleted),
      makeMockTicketingClient(),
      makeMockPosterStorage(),
    ).completeEvent(TENANT_ID, EVENT_ID);
    expect(idempotent.status).toBe('COMPLETED');
    expect(txAlreadyCompleted.event.update).not.toHaveBeenCalled();

    const txInconsistent = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('COMPLETED')),
      session: { findMany: jest.fn(async () => [{ status: 'SCHEDULED' }]) },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txInconsistent),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).completeEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
    });

    const txDraft = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('DRAFT')),
      session: { findMany: jest.fn(async () => [{ status: 'COMPLETED' }]) },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txDraft),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).completeEvent(
        TENANT_ID,
        EVENT_ID,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
    });

    const txPending = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED', 'CANCEL')),
    };
    await expect(
      new EventsService(
        makeMockPrisma(txPending),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).completeEvent(
        TENANT_ID,
        EVENT_ID,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });
  });

  it('rejects completing when SCHEDULED sessions remain or no session is COMPLETED', async () => {
    const txScheduled = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      session: { findMany: jest.fn(async () => [{ status: 'SCHEDULED' }]) },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txScheduled),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).completeEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
    });

    const txAllCancelled = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      session: { findMany: jest.fn(async () => [{ status: 'CANCELLED' }]) },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txAllCancelled),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).completeEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
    });
  });

  it('rejects cross-tenant access and deleting draft with sessions or pending op', async () => {
    const service = new EventsService(
      makeMockPrisma({}),
      makeMockTicketingClient(),
      makeMockPosterStorage(),
    );
    await expect(service.getEvent(TENANT_ID, EVENT_ID)).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.EVENT_NOT_FOUND,
    });

    const txHasSessions = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('DRAFT')),
      session: { count: jest.fn(async () => 1) },
      event: { delete: jest.fn() },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txHasSessions),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).deleteEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.EVENT_HAS_SESSIONS,
    });

    const txPending = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('DRAFT', 'PUBLISH')),
    };
    await expect(
      new EventsService(
        makeMockPrisma(txPending),
        makeMockTicketingClient(),
        makeMockPosterStorage(),
      ).deleteEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });
  });

  it('blocks cancelEvent with 409 SESSION_HAS_TICKET_ACTIVITY and clears pending claim when sold or reserved seats exist', async () => {
    const ticketingClient = makeMockTicketingClient();
    (
      ticketingClient.inspectSessionsInventoryBatch as jest.Mock<() => Promise<unknown>>
    ).mockResolvedValueOnce({
      sessions: [
        {
          sessionId: SESSION_ID,
          totalSeats: 10,
          soldSeats: 2,
          activeReservedSeats: 0,
          availableSeats: 8,
        },
      ],
    });

    let capturedClaimToken: string | null = null;
    const tx1 = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      session: {
        findMany: jest.fn(async () => [
          { id: SESSION_ID, venueId: VENUE_ID, pendingOperation: null },
        ]),
      },
      event: {
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedClaimToken = data.pendingOperationClaimToken ?? null;
          return makeEventRow({ status: 'PUBLISHED', pendingOperation: 'CANCEL' });
        }),
      },
    };
    const clearUpdate = jest.fn(async () => makeEventRow({ status: 'PUBLISHED' }));
    const txClear = {
      $queryRaw: jest.fn(async () => [
        {
          pending_operation: 'CANCEL',
          pending_operation_claim_token: capturedClaimToken,
        },
      ]),
      event: { update: clearUpdate },
    };

    await expect(
      new EventsService(
        makeSequentialPrisma([tx1, txClear]),
        ticketingClient,
        makeMockPosterStorage(),
      ).cancelEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_HAS_TICKET_ACTIVITY,
    });
    expect(ticketingClient.closeSessionSales).not.toHaveBeenCalled();
    expect(clearUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: EVENT_ID },
        data: expect.objectContaining({ pendingOperation: null }),
      }),
    );
  });

  it('uses gateway-prefixed posterUrl and returns distinct sorted cities in listPublishedEvents and getPublishedEvent', async () => {
    const posterKey = '00000000-0000-4000-8000-000000000001.png';
    const eventRow = makeEventRow({
      status: 'PUBLISHED',
      posterKey,
      sessions: [
        { sessionDate: new Date('2027-02-01T00:00:00.000Z'), venue: { city: 'Tehran' } },
        { sessionDate: new Date('2027-02-02T00:00:00.000Z'), venue: { city: ' Shiraz ' } },
        { sessionDate: new Date('2027-02-03T00:00:00.000Z'), venue: { city: 'Tehran' } },
        { sessionDate: new Date('2027-02-04T00:00:00.000Z'), venue: { city: '   ' } },
      ],
    });
    const findMany = jest.fn(async (_args: unknown) => [eventRow]);
    const count = jest.fn(async () => 1);
    const findFirst = jest.fn(async () => eventRow);
    const prisma = {
      $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
      event: { findMany, count, findFirst },
    } as unknown as PrismaService;

    const service = new EventsService(
      prisma,
      makeMockTicketingClient(),
      makeMockPosterStorage(),
    );

    const list = await service.listPublishedEvents({ search: ' Concert ', page: 1, limit: 10 });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'PUBLISHED',
          pendingOperation: null,
          title: { contains: 'Concert', mode: 'insensitive' },
        }),
        include: {
          sessions: {
            where: { status: 'SCHEDULED', pendingOperation: null },
            select: {
              sessionDate: true,
              venue: { select: { city: true } },
            },
          },
        },
      }),
    );
    const calledWhere = (findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
    expect(calledWhere).not.toHaveProperty('OR');
    expect(list.items[0]?.posterUrl).toBe(
      `/api/v1/event-management/public/events/posters/${posterKey}`,
    );
    expect(list.items[0]?.cities).toEqual(['Shiraz', 'Tehran']);

    const detail = await service.getPublishedEvent(EVENT_ID);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: EVENT_ID, status: 'PUBLISHED', pendingOperation: null },
        include: {
          sessions: {
            where: { status: 'SCHEDULED', pendingOperation: null },
            select: {
              sessionDate: true,
              venue: { select: { city: true } },
            },
          },
        },
      }),
    );
    expect(detail.posterUrl).toBe(
      `/api/v1/event-management/public/events/posters/${posterKey}`,
    );
    expect(detail.cities).toEqual(['Shiraz', 'Tehran']);
  });

  it('lists distinct trimmed sorted cities for published events with active scheduled sessions', async () => {
    const venueFindMany = jest.fn(async () => [
      { city: 'Tehran' },
      { city: ' Isfahan ' },
      { city: 'Tehran' },
      { city: '   ' },
    ]);
    const prisma = {
      venue: { findMany: venueFindMany },
    } as unknown as PrismaService;

    const service = new EventsService(
      prisma,
      makeMockTicketingClient(),
      makeMockPosterStorage(),
    );

    const cities = await service.listPublishedEventCities();
    expect(cities).toEqual(['Isfahan', 'Tehran']);
    expect(venueFindMany).toHaveBeenCalledWith({
      where: {
        sessions: {
          some: {
            status: 'SCHEDULED',
            pendingOperation: null,
            event: {
              status: 'PUBLISHED',
              pendingOperation: null,
            },
          },
        },
      },
      select: { city: true },
      distinct: ['city'],
      orderBy: { city: 'asc' },
    });
  });

  it('rejects cancelEvent with 409 LIFECYCLE_OPERATION_PENDING when any scheduled session has pending UPDATE', async () => {
    const ticketing = makeMockTicketingClient();
    const tx = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      session: {
        findMany: jest.fn(async () => [
          { id: SESSION_ID, venueId: VENUE_ID, pendingOperation: 'UPDATE' },
        ]),
      },
      event: { update: jest.fn() },
    };

    await expect(
      new EventsService(makeMockPrisma(tx), ticketing, makeMockPosterStorage()).cancelEvent(
        TENANT_ID,
        EVENT_ID,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });
    expect(tx.event.update).not.toHaveBeenCalled();
    expect(ticketing.closeSessionSales).not.toHaveBeenCalled();
  });

  it('filters public events inclusively by fromDate/toDate, combines city+date on the same session, and reuses identical where clause for findMany and count', async () => {
    const makePrismaForList = (total = 1) => {
      const findMany = jest.fn(async (_args: unknown) => [makeEventRow({ status: 'PUBLISHED' })]);
      const count = jest.fn(async (_args: unknown) => total);
      const prisma = {
        $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
        event: { findMany, count },
      } as unknown as PrismaService;
      return { prisma, findMany, count };
    };

    // No date filters -> no sessions.some filter
    {
      const { prisma, findMany, count } = makePrismaForList(0);
      const service = new EventsService(prisma, makeMockTicketingClient(), makeMockPosterStorage());
      const res = await service.listPublishedEvents({ page: 2, limit: 5 });
      const findWhere = (findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
      const countWhere = (count.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
      expect(findWhere).toEqual(countWhere);
      expect(findWhere).not.toHaveProperty('sessions');
      expect(res).toMatchObject({ total: 0, page: 2, limit: 5, totalPages: 1 });
    }

    // Only fromDate
    {
      const { prisma, findMany, count } = makePrismaForList(7);
      const service = new EventsService(prisma, makeMockTicketingClient(), makeMockPosterStorage());
      const res = await service.listPublishedEvents({ fromDate: '2027-01-05', page: 1, limit: 3 });
      const findWhere = (findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
      const countWhere = (count.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
      expect(findWhere).toEqual(countWhere);
      expect(findWhere).toEqual({
        status: 'PUBLISHED',
        pendingOperation: null,
        sessions: {
          some: {
            status: 'SCHEDULED',
            pendingOperation: null,
            sessionDate: { gte: new Date('2027-01-05T00:00:00.000Z') },
          },
        },
      });
      expect(res).toMatchObject({ total: 7, page: 1, limit: 3, totalPages: 3 });
    }

    // Only toDate
    {
      const { prisma, findMany, count } = makePrismaForList(1);
      const service = new EventsService(prisma, makeMockTicketingClient(), makeMockPosterStorage());
      await service.listPublishedEvents({ toDate: '2027-01-20', page: 1, limit: 10 });
      const findWhere = (findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
      const countWhere = (count.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
      expect(findWhere).toEqual(countWhere);
      expect(findWhere).toEqual({
        status: 'PUBLISHED',
        pendingOperation: null,
        sessions: {
          some: {
            status: 'SCHEDULED',
            pendingOperation: null,
            sessionDate: { lte: new Date('2027-01-20T00:00:00.000Z') },
          },
        },
      });
    }

    // Both fromDate + toDate + city + category + search: same individual session predicate
    {
      const { prisma, findMany, count } = makePrismaForList(12);
      const service = new EventsService(prisma, makeMockTicketingClient(), makeMockPosterStorage());
      const res = await service.listPublishedEvents({
        fromDate: '2027-01-05',
        toDate: '2027-01-05',
        city: ' Tehran ',
        category: 'CONCERT',
        search: ' Gala ',
        page: 2,
        limit: 5,
      });
      const findWhere = (findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
      const countWhere = (count.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
      expect(findWhere).toEqual(countWhere);
      expect(findWhere).toEqual({
        status: 'PUBLISHED',
        pendingOperation: null,
        category: 'CONCERT',
        title: { contains: 'Gala', mode: 'insensitive' },
        sessions: {
          some: {
            status: 'SCHEDULED',
            pendingOperation: null,
            venue: { city: { equals: 'Tehran', mode: 'insensitive' } },
            sessionDate: {
              gte: new Date('2027-01-05T00:00:00.000Z'),
              lte: new Date('2027-01-05T00:00:00.000Z'),
            },
          },
        },
      });
      expect(res).toMatchObject({ total: 12, page: 2, limit: 5, totalPages: 3 });
    }
  });

  it('rejects malformed, impossible, or reversed fromDate/toDate ranges with 400 VALIDATION_ERROR without querying DB', async () => {
    const findMany = jest.fn();
    const count = jest.fn();
    const prisma = {
      $transaction: jest.fn(),
      event: { findMany, count },
    } as unknown as PrismaService;
    const service = new EventsService(prisma, makeMockTicketingClient(), makeMockPosterStorage());

    for (const badQuery of [
      { fromDate: '2027-01-20', toDate: '2027-01-05' },
      { fromDate: '2027-1-5' },
      { toDate: '2027-01-20T00:00:00Z' },
      { fromDate: '2027-02-30' },
      { toDate: '2027-04-31' },
      { fromDate: ' 2027-01-05' },
      { fromDate: '2027-01-05' as unknown as string, toDate: 123 as unknown as string },
    ]) {
      await expect(service.listPublishedEvents(badQuery)).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
      });
    }

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
  });
});


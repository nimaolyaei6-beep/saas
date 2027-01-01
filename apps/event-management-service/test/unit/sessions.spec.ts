import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { computeEventAggregateStatus } from '../../src/common/utils/event-lifecycle.util.js';
import { timeStringToPrismaDate } from '../../src/common/utils/time-format.util.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { SessionsService } from '../../src/sessions/sessions.service.js';
import type { TicketingClientService } from '../../src/ticketing-client/ticketing-client.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const VENUE_ID = '33333333-3333-4333-8333-333333333333';
const SLOT_ID = '44444444-4444-4444-8444-444444444444';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const SEAT_ID = '66666666-6666-4666-8666-666666666666';

function makeSyncResult(sessionIds: string[] = [SESSION_ID]) {
  return {
    sessions: sessionIds.map((sessionId) => ({
      sessionId,
      status: 'SYNCED' as const,
      inserted: 1,
      updated: 0,
      deleted: 0,
      preserved: 0,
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
  return {
    syncSessionInventory: jest.fn(async (sessions: Array<{ sessionId: string }>) =>
      makeSyncResult(sessions.map((s) => s.sessionId)),
    ),
    assertAllSessionsSynced: jest.fn(),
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
    retireSessionInventory: jest.fn(async () => undefined),
  } as unknown as TicketingClientService;
}

function makeSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    eventId: EVENT_ID,
    venueId: VENUE_ID,
    timeSlotId: SLOT_ID,
    sessionDate: new Date('2027-12-30T00:00:00.000Z'),
    ticketPrice: 250000n,
    status: 'SCHEDULED',
    pendingOperation: null,
    pendingOperationLastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    timeSlot: {
      startsAt: timeStringToPrismaDate('14:00'),
      endsAt: timeStringToPrismaDate('16:00'),
    },
    ...overrides,
  };
}

function makeMockPrisma(tx: Record<string, unknown>) {
  return {
    $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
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

describe('SessionsService & Event aggregate lifecycle', () => {
  it('computes Event aggregate status consistently from independent Session statuses', () => {
    expect(computeEventAggregateStatus(['COMPLETED', 'CANCELLED', 'SCHEDULED'])).toBe('PUBLISHED');
    expect(computeEventAggregateStatus(['CANCELLED', 'CANCELLED'])).toBe('CANCELLED');
    expect(computeEventAggregateStatus(['COMPLETED', 'CANCELLED', 'CANCELLED'])).toBe('COMPLETED');
    expect(computeEventAggregateStatus(['COMPLETED'])).toBe('COMPLETED');
  });

  it('creates a valid session locking Event -> Venue -> TimeSlot and serializes BIGINT ticketPrice as decimal string', async () => {
    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
        ])
        .mockResolvedValueOnce([{ id: SLOT_ID, is_active: true }]),
      seat: { count: jest.fn(async () => 50) },
      session: { create: jest.fn(async () => makeSessionRow({ ticketPrice: 9007199254740993n })) },
    };
    const result = await new SessionsService(
      makeMockPrisma(tx),
      makeMockTicketingClient(),
    ).createSession(TENANT_ID, EVENT_ID, {
      venueId: VENUE_ID,
      timeSlotId: SLOT_ID,
      sessionDate: '2027-12-30',
      ticketPrice: '9007199254740993',
    });
    expect(result.ticketPrice).toBe('9007199254740993');
    expect(result.sessionDate).toBe('2027-12-30');
    expect(result.timeSlot).toEqual({ startsAt: '14:00', endsAt: '16:00' });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('runs two-phase INIT_INVENTORY saga when creating a session on a PUBLISHED event', async () => {
    const callOrder: string[] = [];
    let insideTx = false;
    const ticketingClient = {
      syncSessionInventory: jest.fn(async (sessions: Array<{ sessionId: string }>) => {
        expect(insideTx).toBe(false);
        callOrder.push('sync');
        return makeSyncResult(sessions.map((s) => s.sessionId));
      }),
      assertAllSessionsSynced: jest.fn(() => {
        callOrder.push('assertSynced');
      }),
      closeSessionSales: jest.fn(),
      retireSessionInventory: jest.fn(),
    } as unknown as TicketingClientService;

    let capturedInitToken: string | null = null;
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
        count: jest.fn(async () => 20),
        findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]),
      },
      session: {
        create: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedInitToken = data.pendingOperationClaimToken ?? null;
          callOrder.push('tx1.createPendingInit');
          return makeSessionRow({ pendingOperation: 'INIT_INVENTORY' });
        }),
      },
    };
    const tx2 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null },
        ])
        .mockImplementationOnce(async () => [
          {
            id: SESSION_ID,
            event_id: EVENT_ID,
            venue_id: VENUE_ID,
            time_slot_id: SLOT_ID,
            status: 'SCHEDULED',
            pending_operation: 'INIT_INVENTORY',
            pending_operation_attempts: 0,
            pending_operation_claim_token: capturedInitToken,
            pending_operation_lease_expires_at: null,
          },
        ]),
      session: {
        update: jest.fn(async () => {
          callOrder.push('tx2.clearPending');
          return makeSessionRow({ pendingOperation: null });
        }),
      },
    };
    let idx = 0;
    const txs = [tx1, tx2];
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => {
        insideTx = true;
        try {
          return await cb(txs[idx++]);
        } finally {
          insideTx = false;
        }
      }),
    } as unknown as PrismaService;

    const result = await new SessionsService(prisma, ticketingClient).createSession(
      TENANT_ID,
      EVENT_ID,
      {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2027-12-30',
        ticketPrice: '1000',
      },
    );
    expect(result.status).toBe('SCHEDULED');
    expect(callOrder).toEqual(['tx1.createPendingInit', 'sync', 'assertSynced', 'tx2.clearPending']);
  });

  it('rejects negative ticket price and venues exceeding 5,000 seats', async () => {
    const service = new SessionsService(makeMockPrisma({}), makeMockTicketingClient());
    await expect(
      service.createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2027-12-30',
        ticketPrice: '-100',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });

    const txTooManySeats = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
        ]),
      seat: { count: jest.fn(async () => 5_001) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txTooManySeats), makeMockTicketingClient()).createSession(
        TENANT_ID,
        EVENT_ID,
        {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.INVALID_SEAT_LAYOUT,
    });
  });

  it('rejects cross-tenant event, inactive/other-tenant venue, zero-seat venue, and inactive locked TimeSlot', async () => {
    const ticketingClient = makeMockTicketingClient();
    const txNoEvent = {
      $queryRaw: jest.fn<() => Promise<unknown>>().mockResolvedValueOnce([]),
    };
    await expect(
      new SessionsService(makeMockPrisma(txNoEvent), ticketingClient).createSession(
        TENANT_ID,
        EVENT_ID,
        {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND, code: ERROR_CODES.EVENT_NOT_FOUND });

    const txOtherVenue = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: OTHER_TENANT, is_catalog: false, is_active: true },
        ]),
    };
    await expect(
      new SessionsService(makeMockPrisma(txOtherVenue), ticketingClient).createSession(
        TENANT_ID,
        EVENT_ID,
        {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND, code: ERROR_CODES.VENUE_NOT_FOUND });

    const txInactiveVenue = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: null, is_catalog: true, is_active: false },
        ]),
    };
    await expect(
      new SessionsService(makeMockPrisma(txInactiveVenue), ticketingClient).createSession(
        TENANT_ID,
        EVENT_ID,
        {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT, code: ERROR_CODES.VENUE_INACTIVE });

    const txNoSeats = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
        ]),
      seat: { count: jest.fn(async () => 0) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txNoSeats), ticketingClient).createSession(
        TENANT_ID,
        EVENT_ID,
        {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST, code: ERROR_CODES.VENUE_NO_SEATS });

    const txInactiveSlot = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
        ])
        .mockResolvedValueOnce([{ id: SLOT_ID, is_active: false }]),
      seat: { count: jest.fn(async () => 10) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txInactiveSlot), ticketingClient).createSession(
        TENANT_ID,
        EVENT_ID,
        {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.TIME_SLOT_INACTIVE,
    });
  });

  it('maps event/venue schedule unique constraints to 409 SESSION_SCHEDULE_CONFLICT', async () => {
    const baseTx = (constraint: string) => ({
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
        ])
        .mockResolvedValueOnce([{ id: SLOT_ID, is_active: true }]),
      seat: { count: jest.fn(async () => 10) },
      session: {
        create: jest.fn(async () => {
          throw { code: 'P2002', meta: { target: constraint }, message: constraint };
        }),
      },
    });

    await expect(
      new SessionsService(
        makeMockPrisma(baseTx('sessions_event_date_slot_key')),
        makeMockTicketingClient(),
      ).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2027-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
    });

    await expect(
      new SessionsService(
        makeMockPrisma(baseTx('sessions_venue_date_slot_key')),
        makeMockTicketingClient(),
      ).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2027-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
    });
  });

  it('keeps other Sessions independent and closes sales outside tx before updating session status', async () => {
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
      inspectSessionInventory: jest.fn(async (sessionId: string) => {
        expect(insideTx).toBe(false);
        return {
          sessionId,
          totalSeats: 10,
          soldSeats: 0,
          activeReservedSeats: 0,
          availableSeats: 10,
        };
      }),
      retireSessionInventory: jest.fn(),
    } as unknown as TicketingClientService;

    let capturedCancelToken: string | null = null;
    const tx1 = {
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
            pending_operation: null,
            pending_operation_attempts: 0,
            pending_operation_claim_token: null,
            pending_operation_lease_expires_at: null,
          },
        ]),
      seat: { findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]) },
      session: {
        findFirst: jest.fn(async () => ({ eventId: EVENT_ID })),
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedCancelToken = data.pendingOperationClaimToken ?? null;
          callOrder.push('tx1.markPendingCancel');
          return makeSessionRow({ pendingOperation: 'CANCEL' });
        }),
      },
    };
    const tx2 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null },
        ])
        .mockImplementationOnce(async () => [
          {
            id: SESSION_ID,
            event_id: EVENT_ID,
            venue_id: VENUE_ID,
            time_slot_id: SLOT_ID,
            status: 'SCHEDULED',
            pending_operation: 'CANCEL',
            pending_operation_attempts: 0,
            pending_operation_claim_token: capturedCancelToken,
            pending_operation_lease_expires_at: null,
          },
        ]),
      session: {
        update: jest.fn(async () => {
          callOrder.push('tx2.session.update');
          return makeSessionRow({ status: 'CANCELLED' });
        }),
        findMany: jest.fn(async () => [
          { status: 'COMPLETED' },
          { status: 'CANCELLED' },
          { status: 'SCHEDULED' },
        ]),
      },
      event: { update: jest.fn() },
    };
    let idx = 0;
    const txs = [tx1, tx2];
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => {
        insideTx = true;
        try {
          return await cb(txs[idx++]);
        } finally {
          insideTx = false;
        }
      }),
    } as unknown as PrismaService;

    const res = await new SessionsService(prisma, ticketingClient).cancelSession(
      TENANT_ID,
      SESSION_ID,
    );
    expect(res.session.status).toBe('CANCELLED');
    expect(res.eventStatus).toBe('PUBLISHED');
    expect(callOrder).toEqual(['tx1.markPendingCancel', 'closeSales', 'tx2.session.update']);
    expect(tx2.event.update).not.toHaveBeenCalled();
  });

  it('reconciles parent PUBLISHED event to CANCELLED when all sessions cancelled and COMPLETED when at least one completed', async () => {
    let capturedCancelToken: string | null = null;
    const cancelTx1 = {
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
            pending_operation: null,
            pending_operation_attempts: 0,
            pending_operation_claim_token: null,
            pending_operation_lease_expires_at: null,
          },
        ]),
      seat: { findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]) },
      session: {
        findFirst: jest.fn(async () => ({ eventId: EVENT_ID })),
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedCancelToken = data.pendingOperationClaimToken ?? null;
          return makeSessionRow({ pendingOperation: 'CANCEL' });
        }),
      },
    };
    const cancelTx2 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null },
        ])
        .mockImplementationOnce(async () => [
          {
            id: SESSION_ID,
            event_id: EVENT_ID,
            venue_id: VENUE_ID,
            time_slot_id: SLOT_ID,
            status: 'SCHEDULED',
            pending_operation: 'CANCEL',
            pending_operation_attempts: 0,
            pending_operation_claim_token: capturedCancelToken,
            pending_operation_lease_expires_at: null,
          },
        ]),
      session: {
        update: jest.fn(async () => makeSessionRow({ status: 'CANCELLED' })),
        findMany: jest.fn(async () => [{ status: 'CANCELLED' }, { status: 'CANCELLED' }]),
      },
      event: { update: jest.fn(async () => ({ status: 'CANCELLED' })) },
    };
    const cancelledRes = await new SessionsService(
      makeSequentialPrisma([cancelTx1, cancelTx2]),
      makeMockTicketingClient(),
    ).cancelSession(TENANT_ID, SESSION_ID);
    expect(cancelledRes.eventStatus).toBe('CANCELLED');
    expect(cancelTx2.event.update).toHaveBeenCalledWith({
      where: { id: EVENT_ID },
      data: { status: 'CANCELLED' },
    });

    let capturedCompleteToken: string | null = null;
    const completeTx1 = {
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
            pending_operation: null,
            pending_operation_attempts: 0,
            pending_operation_claim_token: null,
            pending_operation_lease_expires_at: null,
          },
        ]),
      seat: { findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]) },
      session: {
        findFirst: jest.fn(async () => ({ eventId: EVENT_ID })),
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedCompleteToken = data.pendingOperationClaimToken ?? null;
          return makeSessionRow({ pendingOperation: 'COMPLETE' });
        }),
      },
    };
    const completeTx2 = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null },
        ])
        .mockImplementationOnce(async () => [
          {
            id: SESSION_ID,
            event_id: EVENT_ID,
            venue_id: VENUE_ID,
            time_slot_id: SLOT_ID,
            status: 'SCHEDULED',
            pending_operation: 'COMPLETE',
            pending_operation_attempts: 0,
            pending_operation_claim_token: capturedCompleteToken,
            pending_operation_lease_expires_at: null,
          },
        ]),
      session: {
        update: jest.fn(async () => makeSessionRow({ status: 'COMPLETED' })),
        findMany: jest.fn(async () => [{ status: 'CANCELLED' }, { status: 'COMPLETED' }]),
      },
      event: { update: jest.fn(async () => ({ status: 'COMPLETED' })) },
    };
    const completedRes = await new SessionsService(
      makeSequentialPrisma([completeTx1, completeTx2]),
      makeMockTicketingClient(),
    ).completeSession(TENANT_ID, SESSION_ID);
    expect(completedRes.eventStatus).toBe('COMPLETED');
    expect(completeTx2.event.update).toHaveBeenCalledWith({
      where: { id: EVENT_ID },
      data: { status: 'COMPLETED' },
    });
  });

  it('rejects operational transitions on a DRAFT event, editing a PUBLISHED event session, pending event ops, or transitioning a terminal session', async () => {
    const ticketingClient = makeMockTicketingClient();
    const txDraftTransition = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValue([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ]),
      session: { findFirst: jest.fn(async () => ({ eventId: EVENT_ID })) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txDraftTransition), ticketingClient).cancelSession(
        TENANT_ID,
        SESSION_ID,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
    });
    await expect(
      new SessionsService(makeMockPrisma(txDraftTransition), ticketingClient).completeSession(
        TENANT_ID,
        SESSION_ID,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
    });

    const txPublished = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null },
        ]),
      session: { findFirst: jest.fn(async () => ({ eventId: EVENT_ID })) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txPublished), ticketingClient).updateSession(
        TENANT_ID,
        SESSION_ID,
        { ticketPrice: '5000' },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT, code: ERROR_CODES.SESSION_IMMUTABLE });

    const txPendingEvent = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: 'PUBLISH' },
        ]),
      session: { findFirst: jest.fn(async () => ({ eventId: EVENT_ID })) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txPendingEvent), ticketingClient).deleteSession(
        TENANT_ID,
        SESSION_ID,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
    });

    const txTerminal = {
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
            status: 'CANCELLED',
            pending_operation: null,
            pending_operation_attempts: 0,
          },
        ]),
      session: { findFirst: jest.fn(async () => ({ eventId: EVENT_ID })) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txTerminal), ticketingClient).completeSession(
        TENANT_ID,
        SESSION_ID,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
    });
  });

  it('rejects session dates before today in Asia/Tehran with 400 VALIDATION_ERROR', async () => {
    const prisma = { $transaction: jest.fn() } as unknown as PrismaService;
    await expect(
      new SessionsService(prisma, makeMockTicketingClient()).createSession(
        TENANT_ID,
        EVENT_ID,
        {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2026-01-01',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('blocks cancelSession with 409 SESSION_HAS_TICKET_ACTIVITY and clears pending claim when active reservations exist', async () => {
    const ticketingClient = makeMockTicketingClient();
    (
      ticketingClient.inspectSessionInventory as jest.Mock<() => Promise<unknown>>
    ).mockResolvedValueOnce({
      sessionId: SESSION_ID,
      totalSeats: 10,
      soldSeats: 0,
      activeReservedSeats: 1,
      availableSeats: 9,
    });

    let capturedCancelToken: string | null = null;
    const tx1 = {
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
            pending_operation: null,
            pending_operation_attempts: 0,
            pending_operation_claim_token: null,
            pending_operation_lease_expires_at: null,
          },
        ]),
      seat: { findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]) },
      session: {
        findFirst: jest.fn(async () => ({ eventId: EVENT_ID })),
        update: jest.fn(async ({ data }: { data: { pendingOperationClaimToken?: string } }) => {
          capturedCancelToken = data.pendingOperationClaimToken ?? null;
          return makeSessionRow({ pendingOperation: 'CANCEL' });
        }),
      },
    };
    const clearUpdate = jest.fn(async () => makeSessionRow({ pendingOperation: null }));
    const txClear = {
      $queryRaw: jest.fn(async () => [
        {
          pending_operation: 'CANCEL',
          pending_operation_claim_token: capturedCancelToken,
        },
      ]),
      session: { update: clearUpdate },
    };

    await expect(
      new SessionsService(
        makeSequentialPrisma([tx1, txClear]),
        ticketingClient,
      ).cancelSession(TENANT_ID, SESSION_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_HAS_TICKET_ACTIVITY,
    });
    expect(ticketingClient.closeSessionSales).not.toHaveBeenCalled();
    expect(clearUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: SESSION_ID },
        data: expect.objectContaining({ pendingOperation: null }),
      }),
    );
  });

  it('lists tenant sessions for a date range with optional eventId filter and statuses', async () => {
    const findMany = jest.fn(async () => [
      {
        id: SESSION_ID,
        status: 'SCHEDULED',
        sessionDate: new Date('2027-02-10T00:00:00.000Z'),
        event: {
          id: EVENT_ID,
          tenantId: TENANT_ID,
          title: 'Winter Gala',
          category: 'CONCERT',
          status: 'PUBLISHED',
          salesStartAt: new Date('2027-01-15T10:00:00.000Z'),
        },
        venue: { id: VENUE_ID, name: 'Main Hall', city: 'Tehran' },
        timeSlot: {
          id: SLOT_ID,
          startsAt: new Date('1970-01-01T18:00:00.000Z'),
          endsAt: new Date('1970-01-01T20:00:00.000Z'),
        },
      },
    ]);
    const prisma = { session: { findMany } } as unknown as PrismaService;
    const service = new SessionsService(prisma, makeMockTicketingClient());

    const res = await service.listTenantSessionsForDateRange({
      tenantId: TENANT_ID,
      from: '2027-02-01',
      to: '2027-02-28',
      eventId: EVENT_ID,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          sessionDate: {
            gte: new Date('2027-02-01T00:00:00.000Z'),
            lte: new Date('2027-02-28T00:00:00.000Z'),
          },
          event: { tenantId: TENANT_ID, id: EVENT_ID },
        },
      }),
    );
    expect(res.sessions).toEqual([
      {
        sessionId: SESSION_ID,
        eventId: EVENT_ID,
        tenantId: TENANT_ID,
        eventTitle: 'Winter Gala',
        eventCategory: 'CONCERT',
        eventStatus: 'PUBLISHED',
        sessionStatus: 'SCHEDULED',
        salesStartAt: '2027-01-15T10:00:00.000Z',
        venueId: VENUE_ID,
        venueName: 'Main Hall',
        venueCity: 'Tehran',
        timeSlotId: SLOT_ID,
        slotDate: '2027-02-10',
        startTime: '18:00',
        endTime: '20:00',
      },
    ]);
  });

  it('rejects listTenantSessionsForDateRange when from > to or date is not a valid calendar date', async () => {
    const findMany = jest.fn(async () => []);
    const prisma = { session: { findMany } } as unknown as PrismaService;
    const service = new SessionsService(prisma, makeMockTicketingClient());

    await expect(
      service.listTenantSessionsForDateRange({
        tenantId: TENANT_ID,
        from: '2027-03-01',
        to: '2027-02-01',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
    });

    await expect(
      service.listTenantSessionsForDateRange({
        tenantId: TENANT_ID,
        from: '2027-02-30',
        to: '2027-03-01',
      }),
    ).rejects.toThrow();

    expect(findMany).not.toHaveBeenCalled();
  });
});


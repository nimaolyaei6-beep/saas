import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { computeEventAggregateStatus } from '../../src/common/utils/event-lifecycle.util.js';
import { timeStringToPrismaDate } from '../../src/common/utils/time-format.util.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import {
  SessionsService,
  parsePendingUpdatePayload,
  type SessionPendingUpdateRecord,
} from '../../src/sessions/sessions.service.js';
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
    inspectSessionsInventoryBatch: jest.fn(async (sessionIds: readonly string[]) => ({
      sessions: sessionIds.map((sessionId) => ({
        sessionId,
        totalSeats: 10,
        soldSeats: 0,
        activeReservedSeats: 0,
        availableSeats: 10,
      })),
    })),
    acquireSessionUpdateGate: jest.fn(
      async (
        sessionId: string,
        payload: { operationId: string; fencingToken: number; expectedRevision: number },
      ) => ({
        sessionId,
        operationId: payload.operationId,
        fencingToken: payload.fencingToken,
        acceptedRevision: payload.expectedRevision,
        acquired: true,
        alreadyHeld: false,
      }),
    ),
    syncSessionAcceptedRevision: jest.fn(
      async (
        sessionId: string,
        payload: { operationId: string; fencingToken: number; newRevision: number },
      ) => ({
        sessionId,
        operationId: payload.operationId,
        fencingToken: payload.fencingToken,
        acceptedRevision: payload.newRevision,
        alreadySynced: false,
      }),
    ),
    releaseSessionUpdateGate: jest.fn(
      async (
        sessionId: string,
        payload: { operationId: string; fencingToken: number; expectedRevision: number },
      ) => ({
        sessionId,
        operationId: payload.operationId,
        fencingToken: payload.fencingToken,
        acceptedRevision: payload.expectedRevision,
        released: true,
        alreadyReleased: false,
      }),
    ),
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

    const txCancelledEvent = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'CANCELLED', pending_operation: null },
        ]),
      session: { findFirst: jest.fn(async () => ({ eventId: EVENT_ID })) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txCancelledEvent), ticketingClient).updateSession(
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

  it('includes sessionRevision in getTicketingContext', async () => {
    const prisma = {
      session: {
        findUnique: jest.fn(async () => ({
          id: SESSION_ID,
          revision: 4,
          sessionDate: new Date('2027-02-10T00:00:00.000Z'),
          ticketPrice: 250000n,
          status: 'SCHEDULED',
          pendingOperation: null,
          event: {
            id: EVENT_ID,
            tenantId: TENANT_ID,
            title: 'Gala',
            category: 'CONCERT',
            status: 'PUBLISHED',
            salesStartAt: null,
            pendingOperation: null,
          },
          venue: { id: VENUE_ID, name: 'Main Hall', city: 'Tehran' },
          timeSlot: {
            id: SLOT_ID,
            startsAt: timeStringToPrismaDate('18:00'),
            endsAt: timeStringToPrismaDate('20:00'),
          },
        })),
      },
    } as unknown as PrismaService;
    const ctx = await new SessionsService(prisma, makeMockTicketingClient()).getTicketingContext(
      SESSION_ID,
    );
    expect(ctx.sessionRevision).toBe(4);
  });

  it('increments revision on DRAFT session update and leaves Ticketing untouched', async () => {
    const ticketing = makeMockTicketingClient();
    const updateMock = jest.fn(async () => makeSessionRow({ ticketPrice: 900000n }));
    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([
          { id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT', pending_operation: null },
        ])
        .mockResolvedValueOnce([
          {
            id: SESSION_ID,
            event_id: EVENT_ID,
            venue_id: VENUE_ID,
            time_slot_id: SLOT_ID,
            session_date: new Date('2027-12-30T00:00:00.000Z'),
            ticket_price: 250000n,
            status: 'SCHEDULED',
            revision: 1,
            pending_operation: null,
            pending_operation_attempts: 0,
            pending_operation_claim_token: null,
            pending_operation_lease_expires_at: null,
            pending_update_payload: null,
          },
        ]),
      session: {
        findFirst: jest.fn(async () => ({ venueId: VENUE_ID, timeSlotId: SLOT_ID })),
        update: updateMock,
      },
    };
    await new SessionsService(makeMockPrisma(tx), ticketing).updateSession(TENANT_ID, SESSION_ID, {
      ticketPrice: '900000',
    });
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ticketPrice: 900000n,
          revision: { increment: 1 },
        }),
      }),
    );
    expect(ticketing.acquireSessionUpdateGate).not.toHaveBeenCalled();
  });

  it('executes full gated PUBLISHED session update lifecycle (no venue change & with venue change)', async () => {
    const makeStatefulHarness = (options: {
      venueId?: string;
      targetVenueId?: string;
      soldSeats?: number;
      activeReservedSeats?: number;
      totalSeats?: number;
      emCommitError?: unknown;
      syncInventoryError?: unknown;
      initialRevision?: number;
    }) => {
      const store = {
        eventStatus: 'PUBLISHED',
        eventPending: null as string | null,
        sessionStatus: 'SCHEDULED',
        venueId: options.venueId ?? VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: new Date('2027-12-30T00:00:00.000Z'),
        ticketPrice: 250000n,
        revision: options.initialRevision ?? 1,
        pendingOperation: null as string | null,
        pendingOperationClaimToken: null as string | null,
        pendingOperationAttempts: 0,
        pendingOperationLastError: null as string | null,
        pendingUpdatePayload: null as unknown,
      };
      const VENUE_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const SEAT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      let emCommitFailedOnce = false;
      let syncFailedOnce = false;

      const makeTx = () => ({
        $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = strings.join(' ').replace(/\s+/g, ' ');
          if (sql.includes('FROM events')) {
            return [
              {
                id: EVENT_ID,
                tenant_id: TENANT_ID,
                status: store.eventStatus,
                pending_operation: store.eventPending,
              },
            ];
          }
          if (sql.includes('FROM venues')) {
            const vid = String(values[0] ?? VENUE_ID);
            return [{ id: vid, tenant_id: TENANT_ID, is_catalog: false, is_active: true }];
          }
          if (sql.includes('FROM time_slots')) {
            return [{ id: SLOT_ID, is_active: true }];
          }
          if (sql.includes('FROM sessions')) {
            return [
              {
                id: SESSION_ID,
                event_id: EVENT_ID,
                venue_id: store.venueId,
                time_slot_id: store.timeSlotId,
                session_date: store.sessionDate,
                ticket_price: store.ticketPrice,
                status: store.sessionStatus,
                revision: store.revision,
                pending_operation: store.pendingOperation,
                pending_operation_attempts: store.pendingOperationAttempts,
                pending_operation_claim_token: store.pendingOperationClaimToken,
                pending_operation_lease_expires_at: null,
                pending_update_payload: store.pendingUpdatePayload,
              },
            ];
          }
          return [];
        }),
        seat: {
          count: jest.fn(async () => 1),
          findMany: jest.fn(async ({ where }: { where: { venueId: string } }) =>
            where.venueId === VENUE_2
              ? [{ id: SEAT_2, rowLabel: 'B', seatNumber: 1 }]
              : [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }],
          ),
        },
        session: {
          findFirst: jest.fn(async ({ select }: { select: Record<string, unknown> }) => {
            if ('eventId' in select && Object.keys(select).length === 1) {
              return { eventId: EVENT_ID };
            }
            if ('venueId' in select && 'timeSlotId' in select) {
              return { venueId: store.venueId, timeSlotId: store.timeSlotId };
            }
            return null;
          }),
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            if (options.emCommitError && !emCommitFailedOnce && typeof data.revision === 'number') {
              emCommitFailedOnce = true;
              throw options.emCommitError;
            }
            if (typeof data.revision === 'number') store.revision = data.revision;
            if (data.sessionDate instanceof Date) store.sessionDate = data.sessionDate;
            if (typeof data.ticketPrice === 'bigint') store.ticketPrice = data.ticketPrice;
            if (data.venue && typeof data.venue === 'object') {
              const v = data.venue as { connect: { id: string } };
              store.venueId = v.connect.id;
            }
            if ('pendingOperation' in data) {
              store.pendingOperation = data.pendingOperation as string | null;
            }
            if ('pendingOperationClaimToken' in data) {
              store.pendingOperationClaimToken = data.pendingOperationClaimToken as string | null;
            }
            if ('pendingOperationAttempts' in data) {
              store.pendingOperationAttempts = data.pendingOperationAttempts as number;
            }
            if ('pendingOperationLastError' in data) {
              store.pendingOperationLastError = data.pendingOperationLastError as string | null;
            }
            if ('pendingUpdatePayload' in data) {
              store.pendingUpdatePayload = data.pendingUpdatePayload;
            }
            return makeSessionRow({
              venueId: store.venueId,
              sessionDate: store.sessionDate,
              ticketPrice: store.ticketPrice,
              pendingOperation: store.pendingOperation,
            });
          }),
        },
        event: {
          findUnique: jest.fn(async () => ({
            tenantId: TENANT_ID,
            pendingOperation: store.eventPending,
          })),
        },
      });

      const prisma = {
        $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(makeTx())),
        $executeRaw: jest.fn(async () => 1),
      } as unknown as PrismaService;

      const ticketing = makeMockTicketingClient();
      (ticketing.inspectSessionsInventoryBatch as jest.Mock<() => Promise<unknown>>).mockResolvedValue({
        sessions: [
          {
            sessionId: SESSION_ID,
            totalSeats: options.totalSeats ?? 10,
            soldSeats: options.soldSeats ?? 0,
            activeReservedSeats: options.activeReservedSeats ?? 0,
            availableSeats:
              (options.totalSeats ?? 10) -
              (options.soldSeats ?? 0) -
              (options.activeReservedSeats ?? 0),
          },
        ],
      });
      if (options.syncInventoryError) {
        (
          ticketing.syncSessionInventory as jest.Mock<
            (sessions: Array<{ sessionId: string }>) => Promise<unknown>
          >
        ).mockImplementation(async (sessions: Array<{ sessionId: string }>) => {
          if (!syncFailedOnce) {
            syncFailedOnce = true;
            throw options.syncInventoryError;
          }
          return makeSyncResult(sessions.map((s) => s.sessionId));
        });
      }

      return { store, prisma, ticketing, VENUE_2, SEAT_2 };
    };

    // 1. Happy path without venue change
    {
      const { store, prisma, ticketing } = makeStatefulHarness({ initialRevision: 2 });
      const res = await new SessionsService(prisma, ticketing).updateSession(
        TENANT_ID,
        SESSION_ID,
        { ticketPrice: '500000' },
      );
      expect(res.ticketPrice).toBe('500000');
      expect(store.revision).toBe(3);
      expect(store.pendingOperation).toBeNull();
      expect(store.pendingUpdatePayload).toBeDefined();
      expect(ticketing.acquireSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: expect.any(String),
        fencingToken: 1,
        expectedRevision: 2,
      });
      expect(ticketing.syncSessionInventory).not.toHaveBeenCalled();
      expect(ticketing.syncSessionAcceptedRevision).toHaveBeenCalledWith(SESSION_ID, {
        operationId: expect.any(String),
        fencingToken: 1,
        expectedRevision: 2,
        newRevision: 3,
      });
      expect(ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: expect.any(String),
        fencingToken: 1,
        expectedRevision: 3,
      });
    }

    // 2. Happy path WITH venue change
    {
      const { store, prisma, ticketing, VENUE_2, SEAT_2 } = makeStatefulHarness({});
      const res = await new SessionsService(prisma, ticketing).updateSession(
        TENANT_ID,
        SESSION_ID,
        { venueId: VENUE_2 },
      );
      expect(res.venueId).toBe(VENUE_2);
      expect(store.revision).toBe(2);
      expect(store.pendingOperation).toBeNull();
      expect(ticketing.syncSessionInventory).toHaveBeenCalledWith(
        [
          {
            sessionId: SESSION_ID,
            seats: [{ seatId: SEAT_2, rowLabel: 'B', seatNumber: 1 }],
            gateOperationId: expect.any(String),
            gateFencingToken: 1,
          },
        ],
        expect.anything(),
      );
    }

    // 3. Sold seats > 0 -> aborts cleanly with 409 SESSION_HAS_TICKET_ACTIVITY and releases gate at baseRevision
    {
      const { store, prisma, ticketing } = makeStatefulHarness({ soldSeats: 1 });
      await expect(
        new SessionsService(prisma, ticketing).updateSession(TENANT_ID, SESSION_ID, {
          ticketPrice: '500000',
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        code: ERROR_CODES.SESSION_HAS_TICKET_ACTIVITY,
      });
      expect(store.ticketPrice).toBe(250000n);
      expect(store.revision).toBe(1);
      expect(store.pendingOperation).toBeNull();
      expect(ticketing.syncSessionInventory).not.toHaveBeenCalled();
      expect(ticketing.syncSessionAcceptedRevision).not.toHaveBeenCalled();
      expect(ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: expect.any(String),
        fencingToken: 1,
        expectedRevision: 1,
      });
    }

    // 4. Empty inventory summary (totalSeats === 0) fails closed and keeps pending UPDATE
    {
      const { store, prisma, ticketing } = makeStatefulHarness({ totalSeats: 0 });
      await expect(
        new SessionsService(prisma, ticketing).updateSession(TENANT_ID, SESSION_ID, {
          ticketPrice: '500000',
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
      });
      expect(store.pendingOperation).toBe('UPDATE');
      expect(store.revision).toBe(1);
      expect(ticketing.releaseSessionUpdateGate).not.toHaveBeenCalled();
    }

    // 5. EM unique conflict after venue sync triggers ROLLING_BACK_INVENTORY to restore previousSeats
    {
      const { store, prisma, ticketing, VENUE_2, SEAT_2 } = makeStatefulHarness({
        emCommitError: { code: 'P2002', message: 'sessions_venue_date_slot_key' },
      });
      await expect(
        new SessionsService(prisma, ticketing).updateSession(TENANT_ID, SESSION_ID, {
          venueId: VENUE_2,
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        code: ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
      });
      expect(store.venueId).toBe(VENUE_ID);
      expect(store.revision).toBe(1);
      expect(store.pendingOperation).toBeNull();
      expect(ticketing.syncSessionInventory).toHaveBeenNthCalledWith(
        1,
        [
          expect.objectContaining({
            sessionId: SESSION_ID,
            seats: [{ seatId: SEAT_2, rowLabel: 'B', seatNumber: 1 }],
          }),
        ],
        expect.anything(),
      );
      expect(ticketing.syncSessionInventory).toHaveBeenNthCalledWith(
        2,
        [
          expect.objectContaining({
            sessionId: SESSION_ID,
            seats: [{ seatId: SEAT_ID, rowLabel: 'A', seatNumber: 1 }],
          }),
        ],
        expect.anything(),
      );
      expect(ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: expect.any(String),
        fencingToken: 1,
        expectedRevision: 1,
      });
    }

    // 6. INVENTORY_HISTORY_CONFLICT on venue sync aborts cleanly without mutating EM
    {
      const { AppException } = await import('../../src/common/exceptions/app.exception.js');
      const { store, prisma, ticketing, VENUE_2 } = makeStatefulHarness({
        syncInventoryError: new AppException(
          ERROR_CODES.CONFLICT,
          'seat history conflict',
          HttpStatus.CONFLICT,
          { upstreamCode: 'INVENTORY_HISTORY_CONFLICT' },
        ),
      });
      await expect(
        new SessionsService(prisma, ticketing).updateSession(TENANT_ID, SESSION_ID, {
          venueId: VENUE_2,
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        code: ERROR_CODES.CONFLICT,
      });
      expect(store.venueId).toBe(VENUE_ID);
      expect(store.revision).toBe(1);
      expect(store.pendingOperation).toBeNull();
      expect(ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: expect.any(String),
        fencingToken: 1,
        expectedRevision: 1,
      });
    }

    // 7. STALE_GATE_OWNER during sync never aborts/clears EM pending state
    {
      const { AppException } = await import('../../src/common/exceptions/app.exception.js');
      const { store, prisma, ticketing, VENUE_2 } = makeStatefulHarness({
        syncInventoryError: new AppException(
          ERROR_CODES.CONFLICT,
          'stale worker',
          HttpStatus.CONFLICT,
          { upstreamCode: 'STALE_GATE_OWNER' },
        ),
      });
      await expect(
        new SessionsService(prisma, ticketing).updateSession(TENANT_ID, SESSION_ID, {
          venueId: VENUE_2,
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
      });
      expect(store.pendingOperation).toBe('UPDATE');
      expect(ticketing.releaseSessionUpdateGate).not.toHaveBeenCalled();
    }
  });

  it('reconciles UPDATE across all stages, increments ownerEpoch, and fails closed on unknown op or malformed payload', async () => {
    // Unknown pending_operation must fail closed and never mutate status or clear pending_operation
    {
      const updateMock = jest.fn(async () => makeSessionRow());
      const tx = {
        $queryRaw: jest.fn(async () => [
          {
            id: SESSION_ID,
            event_id: EVENT_ID,
            venue_id: VENUE_ID,
            status: 'SCHEDULED',
            revision: 1,
            pending_operation: 'UNKNOWN_OP',
            pending_operation_attempts: 0,
            pending_update_payload: null,
          },
        ]),
        session: { update: updateMock },
      };
      const ticketing = makeMockTicketingClient();
      const result = await new SessionsService(makeMockPrisma(tx), ticketing).reconcilePendingSession(
        SESSION_ID,
      );
      expect(result).toBe(false);
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({ status: expect.anything(), pendingOperation: null }),
        }),
      );
      expect(ticketing.closeSessionSales).not.toHaveBeenCalled();
      expect(ticketing.releaseSessionUpdateGate).not.toHaveBeenCalled();
    }

    // Malformed pending_update_payload must fail closed
    {
      const updateMock = jest.fn(async () => makeSessionRow());
      const tx = {
        $queryRaw: jest.fn(async () => [
          {
            id: SESSION_ID,
            event_id: EVENT_ID,
            venue_id: VENUE_ID,
            status: 'SCHEDULED',
            revision: 1,
            pending_operation: 'UPDATE',
            pending_operation_attempts: 0,
            pending_update_payload: { broken: true },
          },
        ]),
        event: { findUnique: jest.fn(async () => ({ tenantId: TENANT_ID, pendingOperation: null })) },
        session: { update: updateMock },
      };
      const ticketing = makeMockTicketingClient();
      const result = await new SessionsService(makeMockPrisma(tx), ticketing).reconcilePendingSession(
        SESSION_ID,
      );
      expect(result).toBe(false);
      expect(ticketing.acquireSessionUpdateGate).not.toHaveBeenCalled();
      expect(ticketing.releaseSessionUpdateGate).not.toHaveBeenCalled();
    }

    // Recovery from EM_UPDATED calls acquire with alreadySyncedTargetRevision, syncs revision, releases gate, clears pending
    {
      const opId = '77777777-7777-4777-8777-777777777777';
      const initialPayload: SessionPendingUpdateRecord = {
        operationId: opId,
        ownerEpoch: 2,
        stage: 'EM_UPDATED',
        baseRevision: 1,
        targetRevision: 2,
        previous: {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '250000',
        },
        target: {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '400000',
        },
        venueChanged: false,
      };
      const store = {
        claimToken: null as string | null,
        pendingOperation: 'UPDATE' as string | null,
        revision: 2,
        status: 'SCHEDULED' as string,
        payload: initialPayload as unknown,
      };
      const sessionUpdates: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join(' ');
          if (sql.includes('FROM events')) {
            return [{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null }];
          }
          return [
            {
              id: SESSION_ID,
              event_id: EVENT_ID,
              venue_id: VENUE_ID,
              time_slot_id: SLOT_ID,
              session_date: new Date('2027-12-30T00:00:00.000Z'),
              ticket_price: 400000n,
              status: store.status,
              revision: store.revision,
              pending_operation: store.pendingOperation,
              pending_operation_attempts: 0,
              pending_operation_claim_token: store.claimToken,
              pending_operation_lease_expires_at: null,
              pending_update_payload: store.payload,
            },
          ];
        }),
        event: { findUnique: jest.fn(async () => ({ tenantId: TENANT_ID, pendingOperation: null })) },
        session: {
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            sessionUpdates.push(data);
            if ('pendingOperationClaimToken' in data) {
              store.claimToken = data.pendingOperationClaimToken as string | null;
            }
            if ('pendingOperation' in data) {
              store.pendingOperation = data.pendingOperation as string | null;
            }
            if ('pendingUpdatePayload' in data) {
              store.payload = data.pendingUpdatePayload;
            }
            if (typeof data.revision === 'number') {
              store.revision = data.revision;
            }
            if (typeof data.status === 'string') {
              store.status = data.status;
            }
            return makeSessionRow({ status: store.status, ticketPrice: 400000n });
          }),
        },
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
        $executeRaw: jest.fn(async () => 1),
      } as unknown as PrismaService;
      const ticketing = makeMockTicketingClient();
      const ok = await new SessionsService(prisma, ticketing).reconcilePendingSession(SESSION_ID);
      expect(ok).toBe(true);
      expect(store.pendingOperation).toBeNull();
      expect(store.status).toBe('SCHEDULED');
      expect(store.revision).toBe(2);
      // EM mutation must NOT be repeated and status must never become CANCELLED/COMPLETED
      expect(sessionUpdates.some((u) => 'revision' in u)).toBe(false);
      expect(sessionUpdates.some((u) => 'ticketPrice' in u || 'sessionDate' in u || 'venue' in u || 'timeSlot' in u)).toBe(false);
      expect(sessionUpdates.some((u) => 'status' in u)).toBe(false);
      expect(ticketing.syncSessionInventory).not.toHaveBeenCalled();
      expect(ticketing.inspectSessionsInventoryBatch).not.toHaveBeenCalled();
      expect(ticketing.acquireSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: opId,
        fencingToken: 3,
        expectedRevision: 1,
        alreadySyncedTargetRevision: 2,
      });
      expect(ticketing.syncSessionAcceptedRevision).toHaveBeenCalledWith(SESSION_ID, {
        operationId: opId,
        fencingToken: 3,
        expectedRevision: 1,
        newRevision: 2,
      });
      expect(ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: opId,
        fencingToken: 3,
        expectedRevision: 2,
      });
    }

    // Recovery from ABORTING skips acquireUpdateGate and calls releaseUpdateGate directly at baseRevision
    {
      const opId = '88888888-8888-4888-8888-888888888888';
      const store = {
        claimToken: null as string | null,
        pendingOperation: 'UPDATE' as string | null,
        status: 'SCHEDULED' as string,
        revision: 1,
        payload: {
          operationId: opId,
          ownerEpoch: 1,
          stage: 'ABORTING',
          baseRevision: 1,
          targetRevision: 2,
          previous: {
            venueId: VENUE_ID,
            timeSlotId: SLOT_ID,
            sessionDate: '2027-12-30',
            ticketPrice: '250000',
          },
          target: {
            venueId: VENUE_ID,
            timeSlotId: SLOT_ID,
            sessionDate: '2027-12-30',
            ticketPrice: '400000',
          },
          venueChanged: false,
          abortReason: { code: 'SESSION_HAS_TICKET_ACTIVITY', message: 'sold' },
        } as unknown,
      };
      const sessionUpdates: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join(' ');
          if (sql.includes('FROM events')) {
            return [{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null }];
          }
          if (store.pendingOperation === null) {
            return [];
          }
          return [
            {
              id: SESSION_ID,
              event_id: EVENT_ID,
              venue_id: VENUE_ID,
              time_slot_id: SLOT_ID,
              session_date: new Date('2027-12-30T00:00:00.000Z'),
              ticket_price: 250000n,
              status: store.status,
              revision: store.revision,
              pending_operation: store.pendingOperation,
              pending_operation_attempts: 0,
              pending_operation_claim_token: store.claimToken,
              pending_operation_lease_expires_at: null,
              pending_update_payload: store.payload,
            },
          ];
        }),
        event: { findUnique: jest.fn(async () => ({ tenantId: TENANT_ID, pendingOperation: null })) },
        session: {
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            sessionUpdates.push(data);
            if ('pendingOperationClaimToken' in data) {
              store.claimToken = data.pendingOperationClaimToken as string | null;
            }
            if ('pendingOperation' in data) {
              store.pendingOperation = data.pendingOperation as string | null;
            }
            if ('pendingUpdatePayload' in data) {
              store.payload = data.pendingUpdatePayload;
            }
            if (typeof data.revision === 'number') {
              store.revision = data.revision;
            }
            if (typeof data.status === 'string') {
              store.status = data.status;
            }
            return makeSessionRow({ status: store.status });
          }),
        },
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
        $executeRaw: jest.fn(async () => 1),
      } as unknown as PrismaService;
      const ticketing = makeMockTicketingClient();
      const service = new SessionsService(prisma, ticketing);
      const ok = await service.reconcilePendingSession(SESSION_ID);
      expect(ok).toBe(true);
      expect(store.pendingOperation).toBeNull();
      expect(store.status).toBe('SCHEDULED');
      expect(store.revision).toBe(1);
      expect(sessionUpdates.some((u) => 'status' in u || 'revision' in u)).toBe(false);
      expect(ticketing.acquireSessionUpdateGate).not.toHaveBeenCalled();
      expect(ticketing.syncSessionInventory).not.toHaveBeenCalled();
      expect(ticketing.syncSessionAcceptedRevision).not.toHaveBeenCalled();
      expect(ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: opId,
        fencingToken: 2,
        expectedRevision: 1,
      });

      // Repeating recovery after ABORTING completed is a safe no-op
      const repeated = await service.reconcilePendingSession(SESSION_ID);
      expect(repeated).toBe(false);
      expect(ticketing.releaseSessionUpdateGate).toHaveBeenCalledTimes(1);
      expect(ticketing.syncSessionInventory).not.toHaveBeenCalled();
    }

    // ABORTING recovery does not clear pending state when a newer worker/operation owns the gate
    {
      const { AppException } = await import('../../src/common/exceptions/app.exception.js');
      const opId = '89898989-8989-4898-8898-898989898989';
      const store = {
        claimToken: null as string | null,
        pendingOperation: 'UPDATE' as string | null,
        payload: {
          operationId: opId,
          ownerEpoch: 1,
          stage: 'ABORTING',
          baseRevision: 1,
          targetRevision: 2,
          previous: {
            venueId: VENUE_ID,
            timeSlotId: SLOT_ID,
            sessionDate: '2027-12-30',
            ticketPrice: '250000',
          },
          target: {
            venueId: VENUE_ID,
            timeSlotId: SLOT_ID,
            sessionDate: '2027-12-30',
            ticketPrice: '400000',
          },
          venueChanged: false,
          abortReason: { code: 'SESSION_HAS_TICKET_ACTIVITY', message: 'sold' },
        } as unknown,
      };
      const tx = {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join(' ');
          if (sql.includes('FROM events')) {
            return [{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null }];
          }
          return [
            {
              id: SESSION_ID,
              event_id: EVENT_ID,
              venue_id: VENUE_ID,
              time_slot_id: SLOT_ID,
              session_date: new Date('2027-12-30T00:00:00.000Z'),
              ticket_price: 250000n,
              status: 'SCHEDULED',
              revision: 1,
              pending_operation: store.pendingOperation,
              pending_operation_attempts: 0,
              pending_operation_claim_token: store.claimToken,
              pending_operation_lease_expires_at: null,
              pending_update_payload: store.payload,
            },
          ];
        }),
        event: { findUnique: jest.fn(async () => ({ tenantId: TENANT_ID, pendingOperation: null })) },
        session: {
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            if ('pendingOperationClaimToken' in data) {
              store.claimToken = data.pendingOperationClaimToken as string | null;
            }
            if ('pendingOperation' in data) {
              store.pendingOperation = data.pendingOperation as string | null;
            }
            if ('pendingUpdatePayload' in data) {
              store.payload = data.pendingUpdatePayload;
            }
            return makeSessionRow({ status: 'SCHEDULED' });
          }),
        },
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
        $executeRaw: jest.fn(async () => 1),
      } as unknown as PrismaService;
      const ticketing = makeMockTicketingClient();
      (ticketing.releaseSessionUpdateGate as jest.Mock<() => Promise<unknown>>).mockRejectedValueOnce(
        new AppException(ERROR_CODES.CONFLICT, 'stale gate owner', HttpStatus.CONFLICT, {
          upstreamCode: 'STALE_GATE_OWNER',
        }),
      );

      await expect(
        new SessionsService(prisma, ticketing).reconcilePendingSession(SESSION_ID),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
      });
      expect(store.pendingOperation).toBe('UPDATE');
      expect(ticketing.syncSessionInventory).not.toHaveBeenCalled();
    }

    // parsePendingUpdatePayload rejects mismatched revision step or missing seats when venueChanged
    expect(
      parsePendingUpdatePayload({
        operationId: '99999999-9999-4999-8999-999999999999',
        ownerEpoch: 1,
        stage: 'PREPARED',
        baseRevision: 1,
        targetRevision: 3,
        previous: {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '100',
        },
        target: {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '200',
        },
        venueChanged: false,
      }),
    ).toBeNull();
    expect(
      parsePendingUpdatePayload({
        operationId: '99999999-9999-4999-8999-999999999999',
        ownerEpoch: 1,
        stage: 'PREPARED',
        baseRevision: 1,
        targetRevision: 2,
        previous: {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '100',
        },
        target: {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '200',
        },
        venueChanged: true,
      }),
    ).toBeNull();
    expect(
      parsePendingUpdatePayload({
        operationId: '99999999-9999-4999-8999-999999999999',
        ownerEpoch: 1,
        stage: 'UNKNOWN_STAGE',
        baseRevision: 1,
        targetRevision: 2,
        previous: {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '100',
        },
        target: {
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: '2027-12-30',
          ticketPrice: '200',
        },
        venueChanged: false,
      }),
    ).toBeNull();
  });

  it('recovers UPDATE deterministically across PREPARED, GATE_ACQUIRED, INVENTORY_SYNCED, ROLLING_BACK_INVENTORY, REVISION_SYNCED and rejects stale workers', async () => {
    const VENUE_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const SEAT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const PREV_SEATS = [{ seatId: SEAT_ID, rowLabel: 'A', seatNumber: 1 }];
    const TARGET_SEATS = [{ seatId: SEAT_2, rowLabel: 'B', seatNumber: 1 }];

    const makeRecoverHarness = (
      initialPayload: SessionPendingUpdateRecord,
      initialRevision: number,
      options: {
        activeReservedSeats?: number;
        soldSeats?: number;
        totalSeats?: number;
        mutateClaimBeforePersist?: boolean;
      } = {},
    ) => {
      const store = {
        revision: initialRevision,
        venueId: initialRevision === initialPayload.targetRevision && initialPayload.venueChanged
          ? initialPayload.target.venueId
          : initialPayload.previous.venueId,
        timeSlotId: SLOT_ID,
        sessionDate: new Date(`${initialPayload.previous.sessionDate}T00:00:00.000Z`),
        ticketPrice: BigInt(initialPayload.previous.ticketPrice),
        status: 'SCHEDULED' as const,
        pendingOperation: 'UPDATE' as string | null,
        claimToken: null as string | null,
        payload: initialPayload as unknown,
      };
      const updates: Array<Record<string, unknown>> = [];
      let persistCount = 0;

      const tx = {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join(' ');
          if (sql.includes('FROM events')) {
            return [{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED', pending_operation: null }];
          }
          if (sql.includes('FROM venues')) {
            return [{ id: VENUE_2, tenant_id: TENANT_ID, is_catalog: false, is_active: true }];
          }
          return [
            {
              id: SESSION_ID,
              event_id: EVENT_ID,
              venue_id: store.venueId,
              time_slot_id: store.timeSlotId,
              session_date: store.sessionDate,
              ticket_price: store.ticketPrice,
              status: store.status,
              revision: store.revision,
              pending_operation: store.pendingOperation,
              pending_operation_attempts: 0,
              pending_operation_claim_token:
                options.mutateClaimBeforePersist && persistCount >= 1
                  ? 'ffffffff-ffff-4fff-8fff-ffffffffffff'
                  : store.claimToken,
              pending_operation_lease_expires_at: null,
              pending_update_payload: store.payload,
            },
          ];
        }),
        event: { findUnique: jest.fn(async () => ({ tenantId: TENANT_ID, pendingOperation: null })) },
        seat: {
          count: jest.fn(async () => 1),
          findMany: jest.fn(async () => [{ id: SEAT_2, rowLabel: 'B', seatNumber: 1 }]),
        },
        session: {
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            persistCount += 1;
            updates.push(data);
            if ('pendingOperationClaimToken' in data) {
              store.claimToken = data.pendingOperationClaimToken as string | null;
            }
            if ('pendingOperation' in data) {
              store.pendingOperation = data.pendingOperation as string | null;
            }
            if ('pendingUpdatePayload' in data) {
              store.payload = data.pendingUpdatePayload;
            }
            if (typeof data.revision === 'number') {
              store.revision = data.revision;
            }
            if (typeof data.ticketPrice === 'bigint') {
              store.ticketPrice = data.ticketPrice;
            }
            return makeSessionRow({ status: store.status, ticketPrice: store.ticketPrice });
          }),
        },
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
        $executeRaw: jest.fn(async () => 1),
      } as unknown as PrismaService;

      const totalSeats = options.totalSeats ?? 5;
      const soldSeats = options.soldSeats ?? 0;
      const activeReservedSeats = options.activeReservedSeats ?? 0;
      const ticketing = makeMockTicketingClient();
      (ticketing.inspectSessionsInventoryBatch as jest.Mock<() => Promise<unknown>>).mockResolvedValue({
        sessions: [
          {
            sessionId: SESSION_ID,
            totalSeats,
            soldSeats,
            activeReservedSeats,
            availableSeats: totalSeats - soldSeats - activeReservedSeats,
          },
        ],
      });

      return { store, updates, prisma, ticketing };
    };

    const baseFields = {
      venueId: VENUE_ID,
      timeSlotId: SLOT_ID,
      sessionDate: '2027-12-30',
      ticketPrice: '250000',
    };
    const makePayload = (
      stage: SessionPendingUpdateRecord['stage'],
      overrides: Partial<SessionPendingUpdateRecord> = {},
    ): SessionPendingUpdateRecord => ({
      operationId: '77777777-7777-4777-8777-777777777777',
      ownerEpoch: 1,
      stage,
      baseRevision: 1,
      targetRevision: 2,
      previous: baseFields,
      target: { ...baseFields, ticketPrice: '400000' },
      venueChanged: false,
      ...overrides,
    });

    // 1. PREPARED -> acquires gate with ownerEpoch=2, completes cleanly, increments revision once (1 -> 2)
    {
      const h = makeRecoverHarness(makePayload('PREPARED'), 1);
      await expect(new SessionsService(h.prisma, h.ticketing).reconcilePendingSession(SESSION_ID)).resolves.toBe(true);
      expect(h.store.revision).toBe(2);
      expect(h.store.pendingOperation).toBeNull();
      expect(h.ticketing.acquireSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: '77777777-7777-4777-8777-777777777777',
        fencingToken: 2,
        expectedRevision: 1,
      });
      expect(h.ticketing.syncSessionAcceptedRevision).toHaveBeenCalledTimes(1);
      expect(h.ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: '77777777-7777-4777-8777-777777777777',
        fencingToken: 2,
        expectedRevision: 2,
      });
    }

    // 2. GATE_ACQUIRED with activeReservedSeats > 0 (e.g., conservative NULL reserved_until) fails closed to ABORTING
    {
      const h = makeRecoverHarness(makePayload('GATE_ACQUIRED'), 1, { activeReservedSeats: 1 });
      await expect(new SessionsService(h.prisma, h.ticketing).reconcilePendingSession(SESSION_ID)).resolves.toBe(true);
      expect(h.store.revision).toBe(1);
      expect(h.store.pendingOperation).toBeNull();
      expect(h.ticketing.syncSessionInventory).not.toHaveBeenCalled();
      expect(h.ticketing.syncSessionAcceptedRevision).not.toHaveBeenCalled();
      expect(h.ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: '77777777-7777-4777-8777-777777777777',
        fencingToken: 2,
        expectedRevision: 1,
      });
    }

    // 3. INVENTORY_SYNCED (venueChanged) re-asserts gate, does NOT re-sync inventory, commits EM update (revision=2)
    {
      const h = makeRecoverHarness(
        makePayload('INVENTORY_SYNCED', {
          venueChanged: true,
          target: { ...baseFields, venueId: VENUE_2, ticketPrice: '400000' },
          previousSeats: PREV_SEATS,
          targetSeats: TARGET_SEATS,
        }),
        1,
      );
      await expect(new SessionsService(h.prisma, h.ticketing).reconcilePendingSession(SESSION_ID)).resolves.toBe(true);
      expect(h.ticketing.acquireSessionUpdateGate).toHaveBeenCalledTimes(1);
      expect(h.ticketing.syncSessionInventory).not.toHaveBeenCalled();
      expect(h.store.revision).toBe(2);
      expect(h.store.pendingOperation).toBeNull();
      expect(h.ticketing.syncSessionAcceptedRevision).toHaveBeenCalledTimes(1);
      expect(h.ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: '77777777-7777-4777-8777-777777777777',
        fencingToken: 2,
        expectedRevision: 2,
      });
    }

    // 4. ROLLING_BACK_INVENTORY restores previousSeats, never bumps revision, releases at baseRevision
    {
      const h = makeRecoverHarness(
        makePayload('ROLLING_BACK_INVENTORY', {
          venueChanged: true,
          target: { ...baseFields, venueId: VENUE_2, ticketPrice: '400000' },
          previousSeats: PREV_SEATS,
          targetSeats: TARGET_SEATS,
          abortReason: { code: 'SESSION_SCHEDULE_CONFLICT', message: 'conflict' },
        }),
        1,
      );
      await expect(new SessionsService(h.prisma, h.ticketing).reconcilePendingSession(SESSION_ID)).resolves.toBe(true);
      expect(h.ticketing.syncSessionInventory).toHaveBeenCalledWith(
        [
          {
            sessionId: SESSION_ID,
            seats: PREV_SEATS,
            gateOperationId: '77777777-7777-4777-8777-777777777777',
            gateFencingToken: 2,
          },
        ],
        expect.any(Object),
      );
      expect(h.store.revision).toBe(1);
      expect(h.store.pendingOperation).toBeNull();
      expect(h.ticketing.syncSessionAcceptedRevision).not.toHaveBeenCalled();
      expect(h.ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: '77777777-7777-4777-8777-777777777777',
        fencingToken: 2,
        expectedRevision: 1,
      });
    }

    // 5. REVISION_SYNCED skips acquire, inventory sync, and EM update; releases gate at targetRevision and clears pending
    {
      const h = makeRecoverHarness(makePayload('REVISION_SYNCED'), 2);
      await expect(new SessionsService(h.prisma, h.ticketing).reconcilePendingSession(SESSION_ID)).resolves.toBe(true);
      expect(h.ticketing.acquireSessionUpdateGate).not.toHaveBeenCalled();
      expect(h.ticketing.inspectSessionsInventoryBatch).not.toHaveBeenCalled();
      expect(h.ticketing.syncSessionInventory).not.toHaveBeenCalled();
      expect(h.ticketing.syncSessionAcceptedRevision).not.toHaveBeenCalled();
      expect(h.store.revision).toBe(2);
      expect(h.store.pendingOperation).toBeNull();
      expect(h.ticketing.releaseSessionUpdateGate).toHaveBeenCalledWith(SESSION_ID, {
        operationId: '77777777-7777-4777-8777-777777777777',
        fencingToken: 2,
        expectedRevision: 2,
      });
    }

    // 6. Stale worker claim token mismatch refuses to finalize or clear pending state
    {
      const h = makeRecoverHarness(makePayload('REVISION_SYNCED'), 2, {
        mutateClaimBeforePersist: true,
      });
      await expect(
        new SessionsService(h.prisma, h.ticketing).reconcilePendingSession(SESSION_ID),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        code: ERROR_CODES.LIFECYCLE_OPERATION_PENDING,
      });
      expect(h.store.pendingOperation).toBe('UPDATE');
    }
  });
});


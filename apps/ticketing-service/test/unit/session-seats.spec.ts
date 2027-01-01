import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import type { EventManagementClientService } from '../../src/event-management-client/event-management-client.service.js';
import { SessionSeatsService } from '../../src/session-seats/session-seats.service.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const SEAT_1 = '22222222-2222-4222-8222-222222222222';
const SEAT_2 = '33333333-3333-4333-8333-333333333333';
const ORDER_1 = '44444444-4444-4444-8444-444444444444';

function makeEventClient(overrides: Record<string, unknown> = {}) {
  return {
    getSessionTicketingContext: jest.fn(async () => ({
      sessionId: SESSION_ID,
      eventId: '55555555-5555-4555-8555-555555555555',
      tenantId: '66666666-6666-4666-8666-666666666666',
      eventTitle: 'Concert',
      eventCategory: 'CONCERT',
      ticketPrice: '150000',
      eventStatus: 'PUBLISHED',
      sessionStatus: 'SCHEDULED',
      eventPendingOperation: null,
      sessionPendingOperation: null,
      sessionRevision: 1,
      salesEligible: true,
      venueId: '77777777-7777-4777-8777-777777777777',
      venueName: 'Hall',
      timeSlotId: '88888888-8888-4888-8888-888888888888',
      slotDate: '2026-12-31',
      startTime: '19:00',
      endTime: '21:00',
      ...overrides,
    })),
  } as unknown as EventManagementClientService;
}

describe('SessionSeatsService', () => {
  it('hides non-PUBLISHED or non-SCHEDULED sessions on public seat listing and strips internal reservation fields', async () => {
    const prisma = {
      sessionSeat: {
        findMany: jest.fn(async () => [
          {
            id: 'ss-1',
            seatId: SEAT_1,
            rowLabelSnapshot: 'A',
            seatNumberSnapshot: 1,
            status: 'RESERVED',
            salesClosed: false,
          },
        ]),
      },
      sessionReservationControl: {
        findUnique: jest.fn(async () => ({
          acceptedRevision: 1,
          activeGateOperationId: null,
        })),
      },
    } as unknown as PrismaService;

    const publicRes = await new SessionSeatsService(
      prisma,
      makeEventClient(),
    ).getPublicSessionSeats(SESSION_ID);

    expect(publicRes.salesOpen).toBe(true);
    expect(publicRes.seats).toEqual([
      {
        sessionSeatId: 'ss-1',
        seatId: SEAT_1,
        rowLabel: 'A',
        seatNumber: 1,
        status: 'RESERVED',
      },
    ]);

    await expect(
      new SessionSeatsService(
        prisma,
        makeEventClient({ eventStatus: 'DRAFT' }),
      ).getPublicSessionSeats(SESSION_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.SESSION_NOT_FOUND,
    });
  });

  it('refuses to reopen a session with salesClosed tombstones during delayed syncInventory', async () => {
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
        ]),
      sessionSeat: {
        findMany: jest.fn(async () => [
          {
            id: 'ss-1',
            seatId: SEAT_1,
            rowLabelSnapshot: 'A',
            seatNumberSnapshot: 1,
            status: 'AVAILABLE',
            salesClosed: true,
            _count: { orderItems: 0 },
          },
        ]),
        createMany: jest.fn(),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;

    const result = await new SessionSeatsService(prisma, makeEventClient()).syncInventory({
      sessions: [
        {
          sessionId: SESSION_ID,
          seats: [{ seatId: SEAT_1, rowLabel: 'A', seatNumber: 1 }],
        },
      ],
    });

    expect(result.sessions[0]).toEqual({
      sessionId: SESSION_ID,
      status: 'CLOSED_SKIPPED',
      inserted: 0,
      updated: 0,
      deleted: 0,
      preserved: 1,
    });
    expect(tx.sessionSeat.createMany).not.toHaveBeenCalled();
    expect(tx.sessionSeat.update).not.toHaveBeenCalled();
    expect(tx.sessionSeat.deleteMany).not.toHaveBeenCalled();
  });

  it('rejects deleting obsolete seats referenced by order history with 409 INVENTORY_HISTORY_CONFLICT', async () => {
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
        ]),
      sessionSeat: {
        findMany: jest.fn(async () => [
          {
            id: 'ss-old',
            seatId: SEAT_2,
            rowLabelSnapshot: 'B',
            seatNumberSnapshot: 2,
            status: 'AVAILABLE',
            salesClosed: false,
            _count: { orderItems: 1 },
          },
        ]),
        createMany: jest.fn(),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;

    await expect(
      new SessionSeatsService(prisma, makeEventClient()).syncInventory({
        sessions: [
          {
            sessionId: SESSION_ID,
            seats: [{ seatId: SEAT_1, rowLabel: 'A', seatNumber: 1 }],
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVENTORY_HISTORY_CONFLICT,
    });
    expect(tx.sessionSeat.deleteMany).not.toHaveBeenCalled();
  });

  it('writes closed tombstones and expires pending orders on closeSales', async () => {
    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([{ id: ORDER_1, status: 'PENDING_PAYMENT' }]),
      sessionSeat: {
        updateMany: jest
          .fn<() => Promise<{ count: number }>>()
          .mockResolvedValueOnce({ count: 1 })
          .mockResolvedValueOnce({ count: 1 }),
        findMany: jest.fn(async () => [{ seatId: SEAT_1 }]),
        createMany: jest.fn(async () => ({ count: 1 })),
      },
      order: {
        findMany: jest.fn(async () => [{ id: ORDER_1 }]),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      payment: {
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;

    const result = await new SessionSeatsService(prisma, makeEventClient()).closeSales({
      sessions: [
        {
          sessionId: SESSION_ID,
          seats: [
            { seatId: SEAT_1, rowLabel: 'A', seatNumber: 1 },
            { seatId: SEAT_2, rowLabel: 'A', seatNumber: 2 },
          ],
        },
      ],
      reason: 'EVENT_CANCELLED',
    });

    expect(result).toEqual({
      sessionIds: [SESSION_ID],
      closedSeatRows: 1,
      tombstonesInserted: 1,
      expiredOrders: 1,
      releasedSeats: 1,
      failedPendingPayments: 1,
    });
    expect(tx.sessionSeat.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          sessionId: SESSION_ID,
          seatId: SEAT_2,
          salesClosed: true,
          status: 'AVAILABLE',
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('reports salesOpen: false when Event or Session has a pending operation', async () => {
    const prisma = {
      sessionSeat: {
        findMany: jest.fn(async () => [
          {
            id: 'ss-1',
            seatId: SEAT_1,
            rowLabelSnapshot: 'A',
            seatNumberSnapshot: 1,
            status: 'AVAILABLE',
            salesClosed: false,
          },
        ]),
      },
      sessionReservationControl: {
        findUnique: jest.fn(async () => ({
          acceptedRevision: 1,
          activeGateOperationId: null,
        })),
      },
    } as unknown as PrismaService;

    const pendingRes = await new SessionSeatsService(
      prisma,
      makeEventClient({ eventPendingOperation: 'CANCEL', salesEligible: false }),
    ).getPublicSessionSeats(SESSION_ID);
    expect(pendingRes.salesOpen).toBe(false);
  });

  it('rejects syncInventory batches exceeding MAX_TOTAL_SEATS_PER_BATCH (50,000)', async () => {
    const prisma = { $transaction: jest.fn() } as unknown as PrismaService;
    const sessions = Array.from({ length: 11 }, (_, i) => ({
      sessionId: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      seats: Array.from({ length: 5_000 }, (_, s) => ({
        seatId: SEAT_1,
        rowLabel: 'A',
        seatNumber: s + 1,
      })),
    }));

    await expect(
      new SessionSeatsService(prisma, makeEventClient()).syncInventory({ sessions }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('validates SeatSnapshotDto.seatNumber against PostgreSQL INT4 upper bound', async () => {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { MAX_PG_INTEGER, SeatSnapshotDto } = await import(
      '../../src/session-seats/dto/session-seat.dto.js'
    );

    const validDto = plainToInstance(SeatSnapshotDto, {
      seatId: SEAT_1,
      rowLabel: 'A',
      seatNumber: MAX_PG_INTEGER,
    });
    expect(await validate(validDto)).toHaveLength(0);

    const overflowDto = plainToInstance(SeatSnapshotDto, {
      seatId: SEAT_1,
      rowLabel: 'A',
      seatNumber: MAX_PG_INTEGER + 1,
    });
    const errors = await validate(overflowDto);
    expect(errors.some((e) => e.property === 'seatNumber')).toBe(true);
  });

  it('reports salesOpen: false when reservation control is missing, gated, or has mismatched acceptedRevision', async () => {
    const seats = [
      {
        id: 'ss-1',
        seatId: SEAT_1,
        rowLabelSnapshot: 'A',
        seatNumberSnapshot: 1,
        status: 'AVAILABLE',
        salesClosed: false,
      },
    ];
    for (const control of [
      null,
      { acceptedRevision: 1, activeGateOperationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
      { acceptedRevision: 2, activeGateOperationId: null },
    ]) {
      const prisma = {
        sessionSeat: { findMany: jest.fn(async () => seats) },
        sessionReservationControl: { findUnique: jest.fn(async () => control) },
      } as unknown as PrismaService;
      const res = await new SessionSeatsService(
        prisma,
        makeEventClient({ sessionRevision: 1 }),
      ).getPublicSessionSeats(SESSION_ID);
      expect(res.salesOpen).toBe(false);
    }
  });

  it('honors update gate ownership in syncInventory and initializes control row without downgrading revision', async () => {
    const opA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const opB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const makeBaseControl = (overrides: Record<string, unknown> = {}) => ({
      session_id: SESSION_ID,
      accepted_revision: 1,
      active_gate_operation_id: null,
      active_gate_fencing_token: null,
      active_gate_acquired_at: null,
      last_synced_operation_id: null,
      last_released_operation_id: null,
      last_released_fencing_token: null,
      ...overrides,
    });

    // Rejects ungated sync while gate active
    const txGatedReject = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeBaseControl({ active_gate_operation_id: opA, active_gate_fencing_token: 1 }),
        ]),
      sessionSeat: { findMany: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txGatedReject)) } as unknown as PrismaService,
        makeEventClient(),
      ).syncInventory({
        sessions: [{ sessionId: SESSION_ID, seats: [{ seatId: SEAT_1, rowLabel: 'A', seatNumber: 1 }] }],
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_UPDATE_GATE_CONFLICT,
    });

    // Rejects wrong operationId / wrong fencing token
    const txWrongOp = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeBaseControl({ active_gate_operation_id: opA, active_gate_fencing_token: 2 }),
        ]),
      sessionSeat: { findMany: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txWrongOp)) } as unknown as PrismaService,
        makeEventClient(),
      ).syncInventory({
        sessions: [
          {
            sessionId: SESSION_ID,
            gateOperationId: opB,
            gateFencingToken: 2,
            seats: [{ seatId: SEAT_1, rowLabel: 'A', seatNumber: 1 }],
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_UPDATE_GATE_CONFLICT,
    });

    const txWrongToken = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeBaseControl({ active_gate_operation_id: opA, active_gate_fencing_token: 2 }),
        ]),
      sessionSeat: { findMany: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txWrongToken)) } as unknown as PrismaService,
        makeEventClient(),
      ).syncInventory({
        sessions: [
          {
            sessionId: SESSION_ID,
            gateOperationId: opA,
            gateFencingToken: 1,
            seats: [{ seatId: SEAT_1, rowLabel: 'A', seatNumber: 1 }],
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.STALE_GATE_OWNER,
    });

    // Initializes missing control row on first sync
    const createControl = jest.fn(async () => ({}));
    const txInit = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([]),
      sessionSeat: {
        findMany: jest.fn(async () => []),
        createMany: jest.fn(async () => ({ count: 1 })),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
      sessionReservationControl: {
        create: createControl,
        update: jest.fn(),
      },
    };
    await new SessionSeatsService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txInit)) } as unknown as PrismaService,
      makeEventClient(),
    ).syncInventory({
      sessions: [
        {
          sessionId: SESSION_ID,
          sessionRevision: 3,
          seats: [{ seatId: SEAT_1, rowLabel: 'A', seatNumber: 1 }],
        },
      ],
    });
    expect(createControl).toHaveBeenCalledWith({
      data: { sessionId: SESSION_ID, acceptedRevision: 3 },
    });

    // Never downgrades acceptedRevision on ungated sync
    const updateControl = jest.fn(async () => ({}));
    const txNoDowngrade = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([makeBaseControl({ accepted_revision: 5 })]),
      sessionSeat: {
        findMany: jest.fn(async () => []),
        createMany: jest.fn(async () => ({ count: 1 })),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
      sessionReservationControl: {
        create: jest.fn(),
        update: updateControl,
      },
    };
    await new SessionSeatsService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txNoDowngrade)) } as unknown as PrismaService,
      makeEventClient(),
    ).syncInventory({
      sessions: [
        {
          sessionId: SESSION_ID,
          sessionRevision: 2,
          seats: [{ seatId: SEAT_1, rowLabel: 'A', seatNumber: 1 }],
        },
      ],
    });
    expect(updateControl).not.toHaveBeenCalled();
  });

  it('acquires, advances acceptedRevision, and releases update gates with fencing protection including newer reconciler epoch release', async () => {
    const opA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const opB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const dbNow = new Date('2027-01-02T12:00:00.000Z');

    const makeControlRow = (overrides: Record<string, unknown> = {}) => ({
      session_id: SESSION_ID,
      accepted_revision: 1,
      active_gate_operation_id: null,
      active_gate_fencing_token: null,
      active_gate_acquired_at: null,
      last_synced_operation_id: null,
      last_released_operation_id: null,
      last_released_fencing_token: null,
      ...overrides,
    });

    // Acquire fresh gate
    const acqUpdate = jest.fn(async () => ({}));
    const txAcq = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([{ db_now: dbNow }])
        .mockResolvedValueOnce([makeControlRow()])
        .mockResolvedValueOnce([{ has_closed: false }]),
      sessionReservationControl: { update: acqUpdate },
    };
    const acqRes = await new SessionSeatsService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txAcq)) } as unknown as PrismaService,
      makeEventClient(),
    ).acquireUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 1, expectedRevision: 1 });
    expect(acqRes).toEqual({
      sessionId: SESSION_ID,
      operationId: opA,
      fencingToken: 1,
      acceptedRevision: 1,
      acquired: true,
      alreadyHeld: false,
    });
    expect(acqUpdate).toHaveBeenCalledTimes(1);

    // Acquire conflict with different operationId
    const txAcqConflict = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([{ db_now: dbNow }])
        .mockResolvedValueOnce([
          makeControlRow({ active_gate_operation_id: opA, active_gate_fencing_token: 1 }),
        ])
        .mockResolvedValueOnce([{ has_closed: false }]),
      sessionReservationControl: { update: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txAcqConflict)) } as unknown as PrismaService,
        makeEventClient(),
      ).acquireUpdateGate(SESSION_ID, { operationId: opB, fencingToken: 1, expectedRevision: 1 }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_UPDATE_GATE_CONFLICT,
    });

    // Reacquire same op with higher fencingToken advances token
    const tokenBumpUpdate = jest.fn(async () => ({}));
    const txReacq = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([{ db_now: dbNow }])
        .mockResolvedValueOnce([
          makeControlRow({ active_gate_operation_id: opA, active_gate_fencing_token: 1 }),
        ])
        .mockResolvedValueOnce([{ has_closed: false }]),
      sessionReservationControl: { update: tokenBumpUpdate },
    };
    const reacqRes = await new SessionSeatsService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txReacq)) } as unknown as PrismaService,
      makeEventClient(),
    ).acquireUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 2, expectedRevision: 1 });
    expect(reacqRes.alreadyHeld).toBe(true);
    expect(tokenBumpUpdate).toHaveBeenCalledWith({
      where: { sessionId: SESSION_ID },
      data: { activeGateFencingToken: 2 },
    });

    // Sync revision rejects non-monotonic newRevision <= expectedRevision
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn() } as unknown as PrismaService,
        makeEventClient(),
      ).syncAcceptedRevision(SESSION_ID, {
        operationId: opA,
        fencingToken: 2,
        expectedRevision: 2,
        newRevision: 2,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
    });

    // Sync revision succeeds for matching owner
    const syncRevUpdate = jest.fn(async () => ({}));
    const txSyncRev = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeControlRow({ active_gate_operation_id: opA, active_gate_fencing_token: 2 }),
        ]),
      sessionReservationControl: { update: syncRevUpdate },
    };
    const syncRevRes = await new SessionSeatsService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txSyncRev)) } as unknown as PrismaService,
      makeEventClient(),
    ).syncAcceptedRevision(SESSION_ID, {
      operationId: opA,
      fencingToken: 2,
      expectedRevision: 1,
      newRevision: 2,
    });
    expect(syncRevRes.acceptedRevision).toBe(2);
    expect(syncRevRes.alreadySynced).toBe(false);

    // Release rejects strictly lower stale fencing token
    const txRelStale = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeControlRow({
            accepted_revision: 2,
            active_gate_operation_id: opA,
            active_gate_fencing_token: 2,
          }),
        ]),
      sessionReservationControl: { update: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txRelStale)) } as unknown as PrismaService,
        makeEventClient(),
      ).releaseUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 1, expectedRevision: 2 }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.STALE_GATE_OWNER,
    });

    // Release allows newer reconciler epoch (fencingToken=3 > active=2) to finish releasing un-released gate
    const relNewerUpdate = jest.fn(async () => ({}));
    const txRelNewer = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeControlRow({
            accepted_revision: 2,
            active_gate_operation_id: opA,
            active_gate_fencing_token: 2,
            last_synced_operation_id: opA,
          }),
        ]),
      sessionReservationControl: { update: relNewerUpdate },
    };
    const relNewerRes = await new SessionSeatsService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txRelNewer)) } as unknown as PrismaService,
      makeEventClient(),
    ).releaseUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 3, expectedRevision: 2 });
    expect(relNewerRes).toEqual({
      sessionId: SESSION_ID,
      operationId: opA,
      fencingToken: 3,
      acceptedRevision: 2,
      released: true,
      alreadyReleased: false,
    });
    expect(relNewerUpdate).toHaveBeenCalledWith({
      where: { sessionId: SESSION_ID },
      data: {
        activeGateOperationId: null,
        activeGateFencingToken: null,
        activeGateAcquiredAt: null,
        lastReleasedOperationId: opA,
        lastReleasedFencingToken: 3,
      },
    });

    // Release rejects mismatched revision
    const txRelMismatch = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeControlRow({
            accepted_revision: 1,
            active_gate_operation_id: opA,
            active_gate_fencing_token: 2,
          }),
        ]),
      sessionReservationControl: { update: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txRelMismatch)) } as unknown as PrismaService,
        makeEventClient(),
      ).releaseUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 2, expectedRevision: 2 }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_REVISION_MISMATCH,
    });

    // Idempotent release retry when already released by same op and >= fencing token
    const txRelIdemp = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeControlRow({
            accepted_revision: 2,
            last_released_operation_id: opA,
            last_released_fencing_token: 3,
          }),
        ]),
      sessionReservationControl: { update: jest.fn() },
    };
    const relIdempRes = await new SessionSeatsService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txRelIdemp)) } as unknown as PrismaService,
      makeEventClient(),
    ).releaseUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 3, expectedRevision: 2 });
    expect(relIdempRes.alreadyReleased).toBe(true);

    // Idempotent syncAcceptedRevision retry with same operationId does NOT update DB a second time
    const syncRetryUpdate = jest.fn(async () => ({}));
    const txSyncIdemp = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeControlRow({
            accepted_revision: 2,
            active_gate_operation_id: opA,
            active_gate_fencing_token: 2,
            last_synced_operation_id: opA,
          }),
        ]),
      sessionReservationControl: { update: syncRetryUpdate },
    };
    const syncRetryRes = await new SessionSeatsService(
      { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txSyncIdemp)) } as unknown as PrismaService,
      makeEventClient(),
    ).syncAcceptedRevision(SESSION_ID, {
      operationId: opA,
      fencingToken: 2,
      expectedRevision: 1,
      newRevision: 2,
    });
    expect(syncRetryRes).toEqual({
      sessionId: SESSION_ID,
      operationId: opA,
      fencingToken: 2,
      acceptedRevision: 2,
      alreadySynced: true,
    });
    expect(syncRetryUpdate).not.toHaveBeenCalled();

    // Release cannot affect a gate owned by a different operationId
    const relOtherUpdate = jest.fn(async () => ({}));
    const txRelOtherOp = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeControlRow({
            accepted_revision: 2,
            active_gate_operation_id: opB,
            active_gate_fencing_token: 1,
          }),
        ]),
      sessionReservationControl: { update: relOtherUpdate },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txRelOtherOp)) } as unknown as PrismaService,
        makeEventClient(),
      ).releaseUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 3, expectedRevision: 2 }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_UPDATE_GATE_CONFLICT,
    });
    expect(relOtherUpdate).not.toHaveBeenCalled();

    // Stale lower fencing token cannot repeat release after a newer epoch already released
    const txRelStaleAfterRelease = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([
          makeControlRow({
            accepted_revision: 2,
            last_released_operation_id: opA,
            last_released_fencing_token: 3,
          }),
        ]),
      sessionReservationControl: { update: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txRelStaleAfterRelease)) } as unknown as PrismaService,
        makeEventClient(),
      ).releaseUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 2, expectedRevision: 2 }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.STALE_GATE_OWNER,
    });

    // Cannot re-acquire a gate for an operation that was already released
    const txAcqAfterRelease = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([{ db_now: dbNow }])
        .mockResolvedValueOnce([
          makeControlRow({
            accepted_revision: 2,
            last_released_operation_id: opA,
            last_released_fencing_token: 3,
          }),
        ])
        .mockResolvedValueOnce([{ has_closed: false }]),
      sessionReservationControl: { update: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txAcqAfterRelease)) } as unknown as PrismaService,
        makeEventClient(),
      ).acquireUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 4, expectedRevision: 2 }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.STALE_GATE_OWNER,
    });

    // Strictly lower fencing token cannot re-acquire an active gate held by a newer epoch
    const txAcqStaleToken = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce([{ db_now: dbNow }])
        .mockResolvedValueOnce([
          makeControlRow({
            active_gate_operation_id: opA,
            active_gate_fencing_token: 3,
          }),
        ])
        .mockResolvedValueOnce([{ has_closed: false }]),
      sessionReservationControl: { update: jest.fn() },
    };
    await expect(
      new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(txAcqStaleToken)) } as unknown as PrismaService,
        makeEventClient(),
      ).acquireUpdateGate(SESSION_ID, { operationId: opA, fencingToken: 2, expectedRevision: 1 }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.STALE_GATE_OWNER,
    });
  });

  it('treats RESERVED seats with NULL reserved_until conservatively as active/unavailable in getInventorySummariesBatch without mutating them', async () => {
    const dbNow = new Date('2027-01-02T12:00:00.000Z');
    const nowMs = dbNow.getTime();
    let capturedSummarySql = '';

    // Mirrors the exact SQL FILTER predicates verified below
    const evaluateSummarySql = (
      rows: Array<{
        status: 'AVAILABLE' | 'RESERVED' | 'SOLD';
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
          r.status === 'AVAILABLE' ||
          (r.status === 'RESERVED' &&
            r.reservedUntil !== null &&
            r.reservedUntil.getTime() <= nowMs),
      ).length;
      return { totalSeats, soldSeats, activeReservedSeats, availableSeats };
    };

    const runSummaryCase = async (
      rows: Array<{ status: 'AVAILABLE' | 'RESERVED' | 'SOLD'; reservedUntil: Date | null }>,
      overdueOrderIds: string[] = [],
    ) => {
      const seatUpdateMany = jest.fn(async () => ({ count: overdueOrderIds.length }));
      const seatDeleteMany = jest.fn(async () => ({ count: 0 }));
      const queryRaw = jest.fn(async (arg: unknown) => {
        const sqlText =
          Array.isArray(arg) && 'raw' in arg
            ? (arg as TemplateStringsArray).join(' ? ')
            : arg && typeof arg === 'object' && 'strings' in arg
              ? ((arg as { strings: string[] }).strings).join(' ? ')
              : String(arg);
        if (sqlText.includes('pg_advisory_xact_lock')) {
          return [{ locked: '' }];
        }
        if (sqlText.includes('SELECT NOW() AS db_now')) {
          return [{ db_now: dbNow }];
        }
        if (sqlText.includes('FROM orders')) {
          return overdueOrderIds.map((id) => ({ id, status: 'PENDING_PAYMENT' }));
        }
        if (sqlText.includes('FROM session_seats')) {
          capturedSummarySql = sqlText.replace(/\s+/g, ' ').trim();
          const counts = evaluateSummarySql(rows);
          return [
            {
              session_id: SESSION_ID,
              total_seats: BigInt(counts.totalSeats),
              sold_seats: BigInt(counts.soldSeats),
              active_reserved_seats: BigInt(counts.activeReservedSeats),
              available_seats: BigInt(counts.availableSeats),
            },
          ];
        }
        return [];
      });

      const tx = {
        $queryRaw: queryRaw,
        order: {
          findMany: jest.fn(async () => overdueOrderIds.map((id) => ({ id }))),
          updateMany: jest.fn(async () => ({ count: overdueOrderIds.length })),
        },
        payment: {
          updateMany: jest.fn(async () => ({ count: 0 })),
        },
        sessionSeat: {
          updateMany: seatUpdateMany,
          deleteMany: seatDeleteMany,
        },
      };

      const res = await new SessionSeatsService(
        { $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)) } as unknown as PrismaService,
        makeEventClient(),
      ).getInventorySummariesBatch([SESSION_ID]);

      return { summary: res.sessions[0], seatUpdateMany, seatDeleteMany, orderUpdateMany: tx.order.updateMany };
    };

    // Individual cases
    const avail = await runSummaryCase([{ status: 'AVAILABLE', reservedUntil: null }]);
    expect(avail.summary).toEqual({
      sessionId: SESSION_ID,
      totalSeats: 1,
      soldSeats: 0,
      activeReservedSeats: 0,
      availableSeats: 1,
    });

    const active = await runSummaryCase([
      { status: 'RESERVED', reservedUntil: new Date(nowMs + 60_000) },
    ]);
    expect(active.summary).toEqual({
      sessionId: SESSION_ID,
      totalSeats: 1,
      soldSeats: 0,
      activeReservedSeats: 1,
      availableSeats: 0,
    });

    // Expired RESERVED follows existing lazy expiration (expires overdue order first)
    const expired = await runSummaryCase(
      [{ status: 'AVAILABLE', reservedUntil: null }],
      [ORDER_1],
    );
    expect(expired.orderUpdateMany).toHaveBeenCalledTimes(1);
    expect(expired.seatUpdateMany).toHaveBeenCalledTimes(1);
    expect(expired.summary).toEqual({
      sessionId: SESSION_ID,
      totalSeats: 1,
      soldSeats: 0,
      activeReservedSeats: 0,
      availableSeats: 1,
    });

    // Invalid RESERVED with NULL reserved_until MUST NOT count as available and MUST NOT be released/deleted
    const nullExpiry = await runSummaryCase([{ status: 'RESERVED', reservedUntil: null }]);
    expect(nullExpiry.summary).toEqual({
      sessionId: SESSION_ID,
      totalSeats: 1,
      soldSeats: 0,
      activeReservedSeats: 1,
      availableSeats: 0,
    });
    expect(nullExpiry.seatUpdateMany).not.toHaveBeenCalled();
    expect(nullExpiry.seatDeleteMany).not.toHaveBeenCalled();

    // Exact SQL predicate verification
    const normalizedSummarySql = capturedSummarySql.replace(/\s+\)/g, ')');
    expect(normalizedSummarySql).toContain(
      "WHERE status = 'RESERVED' AND (reserved_until IS NULL OR reserved_until > ?)",
    );
    expect(normalizedSummarySql).toContain(
      "WHERE status = 'AVAILABLE' OR (status = 'RESERVED' AND reserved_until IS NOT NULL AND reserved_until <= ?)",
    );
    expect(normalizedSummarySql).not.toContain('reserved_until IS NULL OR reserved_until <=');

    // Mixed inventory: AVAILABLE + active RESERVED + expired RESERVED (non-null) + SOLD + invalid NULL-expiry RESERVED
    const mixed = await runSummaryCase([
      { status: 'AVAILABLE', reservedUntil: null },
      { status: 'RESERVED', reservedUntil: new Date(nowMs + 5 * 60_000) },
      { status: 'RESERVED', reservedUntil: new Date(nowMs - 5 * 60_000) },
      { status: 'SOLD', reservedUntil: null },
      { status: 'RESERVED', reservedUntil: null },
    ]);
    expect(mixed.summary).toEqual({
      sessionId: SESSION_ID,
      totalSeats: 5,
      soldSeats: 1,
      activeReservedSeats: 2, // 1 valid future + 1 invalid NULL-expiry treated conservatively
      availableSeats: 2, // 1 AVAILABLE + 1 non-null expired
    });
    expect(
      mixed.summary.soldSeats +
        mixed.summary.activeReservedSeats +
        mixed.summary.availableSeats,
    ).toBe(mixed.summary.totalSeats);
    expect(mixed.summary.activeReservedSeats).toBeGreaterThan(0);
    expect(mixed.seatUpdateMany).not.toHaveBeenCalled();
    expect(mixed.seatDeleteMany).not.toHaveBeenCalled();
  });
});

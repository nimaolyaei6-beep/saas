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

function makeMockTicketingClient() {
  return {
    syncSessionInventory: jest.fn(async () => undefined),
    closeSessionSales: jest.fn(async () => undefined),
    retireSessionInventory: jest.fn(async () => undefined),
  } as unknown as TicketingClientService;
}

function makeSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    eventId: EVENT_ID,
    venueId: VENUE_ID,
    timeSlotId: SLOT_ID,
    sessionDate: new Date('2026-12-30T00:00:00.000Z'),
    ticketPrice: 250000n,
    status: 'SCHEDULED',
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
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT' }])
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
      sessionDate: '2026-12-30',
      ticketPrice: '9007199254740993',
    });
    expect(result.ticketPrice).toBe('9007199254740993');
    expect(result.sessionDate).toBe('2026-12-30');
    expect(result.timeSlot).toEqual({ startsAt: '14:00', endsAt: '16:00' });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('preserves existing policy permitting session creation on PUBLISHED events and syncs inventory', async () => {
    const ticketingClient = makeMockTicketingClient();
    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED' }])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
        ])
        .mockResolvedValueOnce([{ id: SLOT_ID, is_active: true }]),
      seat: {
        count: jest.fn(async () => 20),
        findMany: jest.fn(async () => [
          { id: SEAT_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      session: { create: jest.fn(async () => makeSessionRow()) },
    };
    const result = await new SessionsService(
      makeMockPrisma(tx),
      ticketingClient,
    ).createSession(TENANT_ID, EVENT_ID, {
      venueId: VENUE_ID,
      timeSlotId: SLOT_ID,
      sessionDate: '2026-12-30',
      ticketPrice: '1000',
    });
    expect(result.status).toBe('SCHEDULED');
    expect(ticketingClient.syncSessionInventory).toHaveBeenCalledTimes(1);
  });

  it('rejects negative ticket price', async () => {
    const service = new SessionsService(makeMockPrisma({}), makeMockTicketingClient());
    await expect(
      service.createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '-100',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });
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
          sessionDate: '2026-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND, code: ERROR_CODES.EVENT_NOT_FOUND });

    const txOtherVenue = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT' }])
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
          sessionDate: '2026-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND, code: ERROR_CODES.VENUE_NOT_FOUND });

    const txInactiveVenue = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT' }])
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
          sessionDate: '2026-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT, code: ERROR_CODES.VENUE_INACTIVE });

    const txNoSeats = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT' }])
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
          sessionDate: '2026-12-30',
          ticketPrice: '1000',
        },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST, code: ERROR_CODES.VENUE_NO_SEATS });

    const txInactiveSlot = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT' }])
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
          sessionDate: '2026-12-30',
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
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT' }])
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
        sessionDate: '2026-12-30',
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
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
    });
  });

  it('keeps other Sessions independent and closes sales before updating session status', async () => {
    const callOrder: string[] = [];
    const ticketingClient = {
      syncSessionInventory: jest.fn(async () => undefined),
      closeSessionSales: jest.fn(async () => {
        callOrder.push('closeSales');
      }),
      retireSessionInventory: jest.fn(async () => undefined),
    } as unknown as TicketingClientService;
    const txRemaining = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED' }])
        .mockResolvedValueOnce([
          { id: SESSION_ID, event_id: EVENT_ID, venue_id: VENUE_ID, time_slot_id: SLOT_ID, status: 'SCHEDULED' },
        ]),
      seat: {
        findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]),
      },
      session: {
        findFirst: jest.fn(async () => ({ eventId: EVENT_ID })),
        update: jest.fn(async () => {
          callOrder.push('session.update');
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
    const res = await new SessionsService(
      makeMockPrisma(txRemaining),
      ticketingClient,
    ).cancelSession(TENANT_ID, SESSION_ID);
    expect(res.session.status).toBe('CANCELLED');
    expect(res.eventStatus).toBe('PUBLISHED');
    expect(callOrder).toEqual(['closeSales', 'session.update']);
    expect(txRemaining.event.update).not.toHaveBeenCalled();
  });

  it('reconciles parent PUBLISHED event to CANCELLED when all sessions cancelled and COMPLETED when at least one completed', async () => {
    const txAllCancelled = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED' }])
        .mockResolvedValueOnce([
          { id: SESSION_ID, event_id: EVENT_ID, venue_id: VENUE_ID, time_slot_id: SLOT_ID, status: 'SCHEDULED' },
        ]),
      seat: {
        findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]),
      },
      session: {
        findFirst: jest.fn(async () => ({ eventId: EVENT_ID })),
        update: jest.fn(async () => makeSessionRow({ status: 'CANCELLED' })),
        findMany: jest.fn(async () => [{ status: 'CANCELLED' }, { status: 'CANCELLED' }]),
      },
      event: { update: jest.fn(async () => ({ status: 'CANCELLED' })) },
    };
    const cancelledRes = await new SessionsService(
      makeMockPrisma(txAllCancelled),
      makeMockTicketingClient(),
    ).cancelSession(TENANT_ID, SESSION_ID);
    expect(cancelledRes.eventStatus).toBe('CANCELLED');
    expect(txAllCancelled.event.update).toHaveBeenCalledWith({
      where: { id: EVENT_ID },
      data: { status: 'CANCELLED' },
    });

    const txCompleted = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED' }])
        .mockResolvedValueOnce([
          { id: SESSION_ID, event_id: EVENT_ID, venue_id: VENUE_ID, time_slot_id: SLOT_ID, status: 'SCHEDULED' },
        ]),
      seat: {
        findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]),
      },
      session: {
        findFirst: jest.fn(async () => ({ eventId: EVENT_ID })),
        update: jest.fn(async () => makeSessionRow({ status: 'COMPLETED' })),
        findMany: jest.fn(async () => [{ status: 'CANCELLED' }, { status: 'COMPLETED' }]),
      },
      event: { update: jest.fn(async () => ({ status: 'COMPLETED' })) },
    };
    const completedRes = await new SessionsService(
      makeMockPrisma(txCompleted),
      makeMockTicketingClient(),
    ).completeSession(TENANT_ID, SESSION_ID);
    expect(completedRes.eventStatus).toBe('COMPLETED');
    expect(txCompleted.event.update).toHaveBeenCalledWith({
      where: { id: EVENT_ID },
      data: { status: 'COMPLETED' },
    });
  });

  it('rejects operational transitions on a DRAFT event, editing a PUBLISHED event session, or transitioning a terminal session', async () => {
    const ticketingClient = makeMockTicketingClient();
    const txDraftTransition = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValue([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'DRAFT' }]),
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
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED' }]),
      session: { findFirst: jest.fn(async () => ({ eventId: EVENT_ID })) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txPublished), ticketingClient).updateSession(
        TENANT_ID,
        SESSION_ID,
        { ticketPrice: '5000' },
      ),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT, code: ERROR_CODES.SESSION_IMMUTABLE });

    const txTerminal = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED' }])
        .mockResolvedValueOnce([
          { id: SESSION_ID, event_id: EVENT_ID, venue_id: VENUE_ID, time_slot_id: SLOT_ID, status: 'CANCELLED' },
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
});

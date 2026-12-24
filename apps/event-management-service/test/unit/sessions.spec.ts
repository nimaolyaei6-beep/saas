import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { timeStringToPrismaDate } from '../../src/common/utils/time-format.util.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { SessionsService } from '../../src/sessions/sessions.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const VENUE_ID = '33333333-3333-4333-8333-333333333333';
const SLOT_ID = '44444444-4444-4444-8444-444444444444';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';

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

describe('SessionsService', () => {
  it('creates a valid session and serializes BIGINT ticketPrice as decimal string', async () => {
    const tx = {
      event: { findFirst: jest.fn(async () => ({ id: EVENT_ID, status: 'DRAFT' })) },
      $queryRaw: jest.fn(async () => [
        { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
      ]),
      seat: { count: jest.fn(async () => 50) },
      timeSlot: { findUnique: jest.fn(async () => ({ id: SLOT_ID, isActive: true })) },
      session: { create: jest.fn(async () => makeSessionRow({ ticketPrice: 9007199254740993n })) },
    };
    const result = await new SessionsService(makeMockPrisma(tx)).createSession(
      TENANT_ID,
      EVENT_ID,
      {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '9007199254740993',
      },
    );
    expect(result.ticketPrice).toBe('9007199254740993');
    expect(result.sessionDate).toBe('2026-12-30');
    expect(result.timeSlot).toEqual({ startsAt: '14:00', endsAt: '16:00' });
  });

  it('rejects negative ticket price', async () => {
    const service = new SessionsService(makeMockPrisma({}));
    await expect(
      service.createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '-100',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });
  });

  it('rejects cross-tenant event, inactive/other-tenant venue, zero-seat venue, and inactive TimeSlot', async () => {
    // Cross-tenant event
    const txNoEvent = {
      event: { findFirst: jest.fn(async () => null) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txNoEvent)).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND, code: ERROR_CODES.EVENT_NOT_FOUND });

    // Other tenant's private venue
    const txOtherVenue = {
      event: { findFirst: jest.fn(async () => ({ id: EVENT_ID, status: 'DRAFT' })) },
      $queryRaw: jest.fn(async () => [
        { id: VENUE_ID, tenant_id: OTHER_TENANT, is_catalog: false, is_active: true },
      ]),
    };
    await expect(
      new SessionsService(makeMockPrisma(txOtherVenue)).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND, code: ERROR_CODES.VENUE_NOT_FOUND });

    // Inactive venue
    const txInactiveVenue = {
      event: { findFirst: jest.fn(async () => ({ id: EVENT_ID, status: 'DRAFT' })) },
      $queryRaw: jest.fn(async () => [
        { id: VENUE_ID, tenant_id: null, is_catalog: true, is_active: false },
      ]),
    };
    await expect(
      new SessionsService(makeMockPrisma(txInactiveVenue)).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT, code: ERROR_CODES.VENUE_INACTIVE });

    // Zero seats
    const txNoSeats = {
      event: { findFirst: jest.fn(async () => ({ id: EVENT_ID, status: 'DRAFT' })) },
      $queryRaw: jest.fn(async () => [
        { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
      ]),
      seat: { count: jest.fn(async () => 0) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txNoSeats)).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST, code: ERROR_CODES.VENUE_NO_SEATS });

    // Inactive TimeSlot
    const txInactiveSlot = {
      event: { findFirst: jest.fn(async () => ({ id: EVENT_ID, status: 'DRAFT' })) },
      $queryRaw: jest.fn(async () => [
        { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
      ]),
      seat: { count: jest.fn(async () => 10) },
      timeSlot: { findUnique: jest.fn(async () => ({ id: SLOT_ID, isActive: false })) },
    };
    await expect(
      new SessionsService(makeMockPrisma(txInactiveSlot)).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.TIME_SLOT_INACTIVE,
    });
  });

  it('maps event/venue schedule unique constraints to 409 SESSION_SCHEDULE_CONFLICT', async () => {
    const baseTx = (constraint: string) => ({
      event: { findFirst: jest.fn(async () => ({ id: EVENT_ID, status: 'DRAFT' })) },
      $queryRaw: jest.fn(async () => [
        { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
      ]),
      seat: { count: jest.fn(async () => 10) },
      timeSlot: { findUnique: jest.fn(async () => ({ id: SLOT_ID, isActive: true })) },
      session: {
        create: jest.fn(async () => {
          throw { code: 'P2002', meta: { target: constraint }, message: constraint };
        }),
      },
    });

    await expect(
      new SessionsService(makeMockPrisma(baseTx('sessions_event_date_slot_key'))).createSession(
        TENANT_ID,
        EVENT_ID,
        { venueId: VENUE_ID, timeSlotId: SLOT_ID, sessionDate: '2026-12-30', ticketPrice: '1000' },
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
    });

    await expect(
      new SessionsService(makeMockPrisma(baseTx('sessions_venue_date_slot_key'))).createSession(
        TENANT_ID,
        EVENT_ID,
        { venueId: VENUE_ID, timeSlotId: SLOT_ID, sessionDate: '2026-12-30', ticketPrice: '1000' },
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.SESSION_SCHEDULE_CONFLICT,
    });
  });

  it('reconciles parent PUBLISHED event to CANCELLED when last session is cancelled and COMPLETED when at least one is completed', async () => {
    const txAllCancelled = {
      session: {
        findFirst: jest.fn(async () => ({
          ...makeSessionRow(),
          event: { id: EVENT_ID, status: 'PUBLISHED' },
        })),
        update: jest.fn(async () => makeSessionRow({ status: 'CANCELLED' })),
        findMany: jest.fn(async () => [{ status: 'CANCELLED' }, { status: 'CANCELLED' }]),
      },
      event: { update: jest.fn(async () => ({ status: 'CANCELLED' })) },
    };
    const cancelledRes = await new SessionsService(makeMockPrisma(txAllCancelled)).cancelSession(
      TENANT_ID,
      SESSION_ID,
    );
    expect(cancelledRes.eventStatus).toBe('CANCELLED');
    expect(txAllCancelled.event.update).toHaveBeenCalledWith({
      where: { id: EVENT_ID },
      data: { status: 'CANCELLED' },
    });

    const txCompleted = {
      session: {
        findFirst: jest.fn(async () => ({
          ...makeSessionRow(),
          event: { id: EVENT_ID, status: 'PUBLISHED' },
        })),
        update: jest.fn(async () => makeSessionRow({ status: 'COMPLETED' })),
        findMany: jest.fn(async () => [{ status: 'CANCELLED' }, { status: 'COMPLETED' }]),
      },
      event: { update: jest.fn(async () => ({ status: 'COMPLETED' })) },
    };
    const completedRes = await new SessionsService(makeMockPrisma(txCompleted)).completeSession(
      TENANT_ID,
      SESSION_ID,
    );
    expect(completedRes.eventStatus).toBe('COMPLETED');
    expect(txCompleted.event.update).toHaveBeenCalledWith({
      where: { id: EVENT_ID },
      data: { status: 'COMPLETED' },
    });
  });

  it('rejects editing a session of a PUBLISHED event or transitioning a terminal session', async () => {
    const txPublished = {
      session: {
        findFirst: jest.fn(async () => ({
          ...makeSessionRow(),
          event: { status: 'PUBLISHED' },
        })),
      },
    };
    await expect(
      new SessionsService(makeMockPrisma(txPublished)).updateSession(TENANT_ID, SESSION_ID, {
        ticketPrice: '5000',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT, code: ERROR_CODES.SESSION_IMMUTABLE });

    const txTerminal = {
      session: {
        findFirst: jest.fn(async () => ({
          ...makeSessionRow({ status: 'CANCELLED' }),
          event: { id: EVENT_ID, status: 'PUBLISHED' },
        })),
      },
    };
    await expect(
      new SessionsService(makeMockPrisma(txTerminal)).completeSession(TENANT_ID, SESSION_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
    });
  });
});

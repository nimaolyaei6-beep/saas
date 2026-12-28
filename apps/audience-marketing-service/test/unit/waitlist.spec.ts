import { describe, expect, it, jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import {
  evaluateSoldOutStatus,
  validateSessionSeatsInventoryPayload,
} from '../../src/ticketing-client/ticketing-client.service.js';
import { WaitlistService } from '../../src/waitlist/waitlist.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const SESSION_1 = '33333333-3333-4333-8333-333333333333';
const EVENT_1 = '44444444-4444-4444-8444-444444444444';
const USER_1 = '55555555-5555-4555-8555-555555555555';

function validSessionContext(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: SESSION_1,
    eventId: EVENT_1,
    tenantId: TENANT_A,
    eventTitle: 'Sold Out Show',
    eventCategory: 'THEATER',
    ticketPrice: '200000',
    eventStatus: 'PUBLISHED',
    sessionStatus: 'SCHEDULED',
    eventPendingOperation: null,
    sessionPendingOperation: null,
    salesEligible: true,
    venueId: '66666666-6666-4666-8666-666666666666',
    venueName: 'Main Hall',
    timeSlotId: '77777777-7777-4777-8777-777777777777',
    slotDate: '2026-12-30',
    startTime: '18:00',
    endTime: '20:00',
    ...overrides,
  };
}

describe('WaitlistService and sold-out inventory validation', () => {
  it('treats inventory as sold out ONLY when salesOpen, non-empty, and all seats are SOLD', () => {
    expect(
      evaluateSoldOutStatus({
        salesOpen: true,
        totalSeats: 0,
        availableSeats: 0,
        reservedSeats: 0,
        soldSeats: 0,
      }),
    ).toBe(false);

    expect(
      evaluateSoldOutStatus({
        salesOpen: true,
        totalSeats: 2,
        availableSeats: 0,
        reservedSeats: 1,
        soldSeats: 1,
      }),
    ).toBe(false);

    expect(
      evaluateSoldOutStatus({
        salesOpen: true,
        totalSeats: 2,
        availableSeats: 1,
        reservedSeats: 0,
        soldSeats: 1,
      }),
    ).toBe(false);

    expect(
      evaluateSoldOutStatus({
        salesOpen: false,
        totalSeats: 2,
        availableSeats: 0,
        reservedSeats: 0,
        soldSeats: 2,
      }),
    ).toBe(false);

    expect(
      evaluateSoldOutStatus({
        salesOpen: true,
        totalSeats: 2,
        availableSeats: 0,
        reservedSeats: 0,
        soldSeats: 2,
      }),
    ).toBe(true);
  });

  it('rejects joining waitlist when session is nonexistent, cancelled, or has RESERVED/AVAILABLE seats', async () => {
    const prisma = { waitlistEntry: { upsert: jest.fn() } };
    const eventClient = {
      getSessionContext: jest.fn(async () => validSessionContext()),
    };
    const ticketingClient = {
      getSessionInventorySummary: jest.fn(async () => ({
        sessionId: SESSION_1,
        tenantId: TENANT_A,
        salesOpen: true,
        totalSeats: 2,
        availableSeats: 0,
        reservedSeats: 1,
        soldSeats: 1,
        isSoldOut: false,
      })),
    };
    const service = new WaitlistService(
      prisma as never,
      eventClient as never,
      ticketingClient as never,
    );

    await expect(service.joinWaitlist(SESSION_1, USER_1)).rejects.toMatchObject({
      code: ERROR_CODES.SESSION_NOT_SOLD_OUT,
    });
    expect(prisma.waitlistEntry.upsert).not.toHaveBeenCalled();

    eventClient.getSessionContext.mockResolvedValueOnce(
      validSessionContext({ sessionStatus: 'CANCELLED', salesEligible: false }),
    );
    await expect(service.joinWaitlist(SESSION_1, USER_1)).rejects.toMatchObject({
      code: ERROR_CODES.SESSION_NOT_ELIGIBLE_FOR_WAITLIST,
    });

    eventClient.getSessionContext.mockRejectedValueOnce(
      new AppException(ERROR_CODES.SESSION_NOT_FOUND, 'Not found', HttpStatus.NOT_FOUND),
    );
    await expect(service.joinWaitlist(SESSION_1, USER_1)).rejects.toMatchObject({
      code: ERROR_CODES.SESSION_NOT_FOUND,
    });
  });

  it('joins, cancels to CANCELLED, and reactivates same record using derived tenantId', async () => {
    const initialCreatedAt = new Date('2026-12-28T10:00:00Z');
    const store = new Map<
      string,
      { sessionId: string; userId: string; tenantId: string; status: string; createdAt: Date; updatedAt: Date }
    >();

    const prisma = {
      waitlistEntry: {
        upsert: jest.fn(
          async ({
            where,
            create,
            update,
          }: {
            where: { sessionId_userId: { sessionId: string; userId: string } };
            create: { sessionId: string; userId: string; tenantId: string; status: string; updatedAt: Date };
            update: { status: string; tenantId: string; updatedAt: Date };
          }) => {
            const key = `${where.sessionId_userId.sessionId}:${where.sessionId_userId.userId}`;
            const existing = store.get(key);
            if (!existing) {
              const row = { ...create, createdAt: initialCreatedAt };
              store.set(key, row);
              return row;
            }
            const updated = { ...existing, ...update };
            store.set(key, updated);
            return updated;
          },
        ),
        findUnique: jest.fn(
          async ({
            where,
          }: {
            where: { sessionId_userId: { sessionId: string; userId: string } };
          }) => store.get(`${where.sessionId_userId.sessionId}:${where.sessionId_userId.userId}`) ?? null,
        ),
        update: jest.fn(
          async ({
            where,
            data,
          }: {
            where: { sessionId_userId: { sessionId: string; userId: string } };
            data: { status: string };
          }) => {
            const key = `${where.sessionId_userId.sessionId}:${where.sessionId_userId.userId}`;
            const updated = { ...store.get(key)!, status: data.status, updatedAt: new Date() };
            store.set(key, updated);
            return updated;
          },
        ),
      },
    };
    const eventClient = {
      getSessionContext: jest.fn(async () => validSessionContext()),
    };
    const ticketingClient = {
      getSessionInventorySummary: jest.fn(async () =>
        validateSessionSeatsInventoryPayload(
          {
            sessionId: SESSION_1,
            tenantId: TENANT_A,
            salesOpen: true,
            seats: [{ status: 'SOLD' }, { status: 'SOLD' }],
          },
          SESSION_1,
        )!,
      ),
    };
    const service = new WaitlistService(
      prisma as never,
      eventClient as never,
      ticketingClient as never,
    );

    const joined = await service.joinWaitlist(SESSION_1, USER_1);
    expect(joined.status).toBe('ACTIVE');
    expect(joined.tenantId).toBe(TENANT_A);

    const left = await service.leaveWaitlist(SESSION_1, USER_1);
    expect(left.status).toBe('CANCELLED');
    expect(left.createdAt).toEqual(initialCreatedAt);

    const rejoined = await service.joinWaitlist(SESSION_1, USER_1);
    expect(rejoined.status).toBe('ACTIVE');
    expect(rejoined.createdAt).toEqual(initialCreatedAt);
    expect(store.size).toBe(1);
  });

  it('prevents an organizer of tenant B from viewing waitlist of tenant A session', async () => {
    const eventClient = {
      getSessionContext: jest.fn(async () => validSessionContext({ tenantId: TENANT_A })),
    };
    const service = new WaitlistService(
      { waitlistEntry: { findMany: jest.fn(), count: jest.fn() } } as never,
      eventClient as never,
      {} as never,
    );

    await expect(
      service.listTenantSessionWaitlist(TENANT_B, SESSION_1, { page: 1, limit: 20 }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.SESSION_NOT_FOUND,
    });
  });
});

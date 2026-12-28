import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import type { VerifiedTenantContext } from '../../src/auth/jwt.types.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { EventsService } from '../../src/events/events.service.js';
import type { TicketingClientService } from '../../src/ticketing-client/ticketing-client.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const VENUE_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const SEAT_ID = '66666666-6666-4666-8666-666666666666';

function makeMockTicketingClient() {
  return {
    syncSessionInventory: jest.fn(async () => undefined),
    closeSessionSales: jest.fn(async () => undefined),
    retireSessionInventory: jest.fn(async () => undefined),
  } as unknown as TicketingClientService;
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
    createdAt: new Date(),
    updatedAt: new Date(),
    sessions: [],
    ...overrides,
  };
}

function makeLockedEventRow(status: string = 'DRAFT') {
  return [{ id: EVENT_ID, tenant_id: TENANT_ID, status }];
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

describe('EventsService', () => {
  it('creates DRAFT events without checking quota and rejects invalid category', async () => {
    const service = new EventsService(makeMockPrisma(), makeMockTicketingClient());
    const created = await service.createEvent(TENANT_ID, {
      title: 'My Event',
      category: 'CONCERT',
    });
    expect(created.status).toBe('DRAFT');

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
    const service = new EventsService(makeMockPrisma(), makeMockTicketingClient());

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
    const service = new EventsService(makeMockPrisma(tx), makeMockTicketingClient());
    await expect(service.publishEvent(TENANT_ID, EVENT_ID, activeContext)).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.EVENT_NO_SCHEDULED_SESSIONS,
    });
  });

  it('enforces maxActiveEvents with tenant advisory lock ($queryRaw) and syncs Ticketing before publishing', async () => {
    const ticketingAtLimit = makeMockTicketingClient();
    const txAtLimit = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce(makeLockedEventRow('DRAFT')),
      session: { findMany: jest.fn(async () => [{ id: SESSION_ID, venueId: VENUE_ID }]) },
      event: { count: jest.fn(async () => 2), update: jest.fn() },
    };
    await expect(
      new EventsService(makeMockPrisma(txAtLimit), ticketingAtLimit).publishEvent(
        TENANT_ID,
        EVENT_ID,
        activeContext,
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.ACTIVE_EVENT_LIMIT_REACHED,
    });
    expect(txAtLimit.$queryRaw).toHaveBeenCalledTimes(2);
    expect(ticketingAtLimit.syncSessionInventory).not.toHaveBeenCalled();

    const callOrder: string[] = [];
    const ticketingBelowLimit = {
      syncSessionInventory: jest.fn(async () => {
        callOrder.push('sync');
      }),
      closeSessionSales: jest.fn(async () => undefined),
      retireSessionInventory: jest.fn(async () => undefined),
    } as unknown as TicketingClientService;
    const txBelowLimit = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ locked: '' }])
        .mockResolvedValueOnce(makeLockedEventRow('DRAFT')),
      session: { findMany: jest.fn(async () => [{ id: SESSION_ID, venueId: VENUE_ID }]) },
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      event: {
        count: jest.fn(async () => 1),
        update: jest.fn(async () => {
          callOrder.push('event.update');
          return makeEventRow({
            status: 'PUBLISHED',
            sessions: [{ sessionDate: new Date('2026-12-30') }],
          });
        }),
      },
    };
    const published = await new EventsService(
      makeMockPrisma(txBelowLimit),
      ticketingBelowLimit,
    ).publishEvent(TENANT_ID, EVENT_ID, activeContext);
    expect(published.status).toBe('PUBLISHED');
    expect(callOrder).toEqual(['sync', 'event.update']);
    expect(txBelowLimit.$queryRaw).toHaveBeenCalledTimes(2);
    expect(published.startsAtDate).toBe('2026-12-30');
  });

  it('locks Event row on updateEvent and rejects editing non-DRAFT events', async () => {
    const txPublished = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      event: { update: jest.fn() },
    };
    await expect(
      new EventsService(
        makeMockPrisma(txPublished),
        makeMockTicketingClient(),
      ).updateEvent(TENANT_ID, EVENT_ID, {
        title: 'New Title',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.EVENT_NOT_EDITABLE,
    });
    expect(txPublished.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('cancels remaining SCHEDULED sessions after closing Ticketing sales and sets PUBLISHED event to CANCELLED', async () => {
    const callOrder: string[] = [];
    const ticketingClient = {
      syncSessionInventory: jest.fn(async () => undefined),
      closeSessionSales: jest.fn(async () => {
        callOrder.push('closeSales');
      }),
      retireSessionInventory: jest.fn(async () => undefined),
    } as unknown as TicketingClientService;
    const tx = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      session: {
        findMany: jest
          .fn<() => Promise<unknown>>()
          .mockResolvedValueOnce([{ id: SESSION_ID, venueId: VENUE_ID }])
          .mockResolvedValueOnce([{ status: 'CANCELLED' }, { status: 'CANCELLED' }]),
        updateMany: jest.fn(async () => {
          callOrder.push('session.updateMany');
          return { count: 2 };
        }),
      },
      event: {
        update: jest.fn(async ({ data }: { data: { status: string } }) =>
          makeEventRow({ status: data.status }),
        ),
      },
    };
    const result = await new EventsService(
      makeMockPrisma(tx),
      ticketingClient,
    ).cancelEvent(TENANT_ID, EVENT_ID);
    expect(result.status).toBe('CANCELLED');
    expect(callOrder).toEqual(['closeSales', 'session.updateMany']);
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, status: 'SCHEDULED' },
      data: { status: 'CANCELLED' },
    });
    expect(tx.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CANCELLED' } }),
    );
  });

  it('preserves COMPLETED sessions and reconciles PUBLISHED event to COMPLETED when cancelling remaining SCHEDULED sessions', async () => {
    const ticketingClient = makeMockTicketingClient();
    const tx = {
      $queryRaw: jest.fn(async () => makeLockedEventRow('PUBLISHED')),
      seat: {
        findMany: jest.fn(async () => [
          { id: SEAT_ID, venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        ]),
      },
      session: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest
          .fn<() => Promise<unknown>>()
          .mockResolvedValueOnce([{ id: SESSION_ID, venueId: VENUE_ID }])
          .mockResolvedValueOnce([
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
      makeMockPrisma(tx),
      ticketingClient,
    ).cancelEvent(TENANT_ID, EVENT_ID);
    expect(result.status).toBe('COMPLETED');
    expect(ticketingClient.closeSessionSales).toHaveBeenCalledTimes(1);
    expect(tx.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'COMPLETED' } }),
    );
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
      ).completeEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
    });
  });

  it('rejects cross-tenant access and deleting draft with sessions', async () => {
    const service = new EventsService(makeMockPrisma({}), makeMockTicketingClient());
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
      ).deleteEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.EVENT_HAS_SESSIONS,
    });
  });
});

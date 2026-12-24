import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import type { VerifiedTenantContext } from '../../src/auth/jwt.types.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { EventsService } from '../../src/events/events.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';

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
    const service = new EventsService(makeMockPrisma());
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
    const service = new EventsService(makeMockPrisma());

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
      $executeRaw: jest.fn(async () => 0),
      event: {
        findFirst: jest.fn(async () => makeEventRow({ sessions: [] })),
        count: jest.fn(async () => 0),
        update: jest.fn(),
      },
    };
    const service = new EventsService(makeMockPrisma(tx));
    await expect(service.publishEvent(TENANT_ID, EVENT_ID, activeContext)).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.EVENT_NO_SCHEDULED_SESSIONS,
    });
  });

  it('enforces maxActiveEvents with tenant advisory lock inside transaction', async () => {
    const txAtLimit = {
      $executeRaw: jest.fn(async () => 0),
      event: {
        findFirst: jest.fn(async () =>
          makeEventRow({ sessions: [{ id: 's1', status: 'SCHEDULED', sessionDate: new Date('2026-12-30') }] }),
        ),
        count: jest.fn(async () => 2),
        update: jest.fn(),
      },
    };
    await expect(
      new EventsService(makeMockPrisma(txAtLimit)).publishEvent(TENANT_ID, EVENT_ID, activeContext),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.ACTIVE_EVENT_LIMIT_REACHED,
    });
    expect(txAtLimit.$executeRaw).toHaveBeenCalledTimes(1);

    const txBelowLimit = {
      $executeRaw: jest.fn(async () => 0),
      event: {
        findFirst: jest.fn(async () =>
          makeEventRow({ sessions: [{ id: 's1', status: 'SCHEDULED', sessionDate: new Date('2026-12-30') }] }),
        ),
        count: jest.fn(async () => 1),
        update: jest.fn(async () =>
          makeEventRow({ status: 'PUBLISHED', sessions: [{ sessionDate: new Date('2026-12-30') }] }),
        ),
      },
    };
    const published = await new EventsService(makeMockPrisma(txBelowLimit)).publishEvent(
      TENANT_ID,
      EVENT_ID,
      activeContext,
    );
    expect(published.status).toBe('PUBLISHED');
    expect(txBelowLimit.$executeRaw).toHaveBeenCalledTimes(1);
    expect(published.startsAtDate).toBe('2026-12-30');
  });

  it('cancels remaining SCHEDULED sessions when cancelling a PUBLISHED event', async () => {
    const tx = {
      event: {
        findFirst: jest.fn(async () => makeEventRow({ status: 'PUBLISHED' })),
        update: jest.fn(async () => makeEventRow({ status: 'CANCELLED' })),
      },
      session: {
        updateMany: jest.fn(async () => ({ count: 2 })),
      },
    };
    const result = await new EventsService(makeMockPrisma(tx)).cancelEvent(TENANT_ID, EVENT_ID);
    expect(result.status).toBe('CANCELLED');
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, status: 'SCHEDULED' },
      data: { status: 'CANCELLED' },
    });
  });

  it('rejects completing when SCHEDULED sessions remain or no session is COMPLETED', async () => {
    const txScheduled = {
      event: {
        findFirst: jest.fn(async () =>
          makeEventRow({ status: 'PUBLISHED', sessions: [{ status: 'SCHEDULED' }] }),
        ),
      },
    };
    await expect(
      new EventsService(makeMockPrisma(txScheduled)).completeEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
    });

    const txAllCancelled = {
      event: {
        findFirst: jest.fn(async () =>
          makeEventRow({ status: 'PUBLISHED', sessions: [{ status: 'CANCELLED' }] }),
        ),
      },
    };
    await expect(
      new EventsService(makeMockPrisma(txAllCancelled)).completeEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.INVALID_EVENT_STATE_TRANSITION,
    });
  });

  it('rejects cross-tenant access and deleting draft with sessions', async () => {
    const service = new EventsService(makeMockPrisma({}));
    await expect(service.getEvent(TENANT_ID, EVENT_ID)).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.EVENT_NOT_FOUND,
    });

    const txHasSessions = {
      event: {
        findFirst: jest.fn(async () => makeEventRow({ _count: { sessions: 1 } })),
        delete: jest.fn(),
      },
    };
    await expect(
      new EventsService(makeMockPrisma(txHasSessions)).deleteEvent(TENANT_ID, EVENT_ID),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.EVENT_HAS_SESSIONS,
    });
  });
});

import { jest } from '@jest/globals';
import { HttpStatus, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { InternalServiceKeyGuard } from '../../src/auth/guards/internal-service-key.guard.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { EventsService } from '../../src/events/events.service.js';
import { INTERNAL_SERVICE_KEY_HEADER } from '../../src/identity-client/identity-client.service.js';
import { SessionsService } from '../../src/sessions/sessions.service.js';
import { TicketingClientService } from '../../src/ticketing-client/ticketing-client.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const VENUE_ID = '33333333-3333-4333-8333-333333333333';
const SLOT_ID = '44444444-4444-4444-8444-444444444444';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const SEAT_ID = '66666666-6666-4666-8666-666666666666';

function makeConfig(overrides: Partial<AppEnvConfig> = {}) {
  const cfg: AppEnvConfig = {
    NODE_ENV: 'test',
    EVENT_MANAGEMENT_PORT: 3002,
    EVENT_DATABASE_URL: 'postgresql://u:p@localhost:5433/event_db_test',
    JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
    INTERNAL_SERVICE_KEY: 'test-internal-key-at-least-32-chars',
    IDENTITY_SERVICE_URL: 'http://identity:3001',
    TICKETING_SERVICE_URL: 'http://ticketing:3003',
    SERVICE_HTTP_TIMEOUT_MS: 200,
    CORS_ORIGINS: [],
    SWAGGER_ENABLED: false,
    ...overrides,
  };
  return {
    get: (key: keyof AppEnvConfig) => cfg[key],
  } as unknown as ConfigService<AppEnvConfig, true>;
}

describe('Event Management ↔ Ticketing integration', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('guards internal endpoints with timing-safe InternalServiceKeyGuard', () => {
    const guard = new InternalServiceKeyGuard(makeConfig());
    const makeCtx = (key?: string) =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({
            headers: key ? { [INTERNAL_SERVICE_KEY_HEADER]: key } : {},
          }),
        }),
      }) as unknown as ExecutionContext;

    expect(guard.canActivate(makeCtx('test-internal-key-at-least-32-chars'))).toBe(true);
    expect(() => guard.canActivate(makeCtx('wrong-key'))).toThrow(
      expect.objectContaining({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.INVALID_INTERNAL_SERVICE_KEY,
      }),
    );
    expect(() => guard.canActivate(makeCtx())).toThrow(
      expect.objectContaining({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.INVALID_INTERNAL_SERVICE_KEY,
      }),
    );
  });

  it('fails closed with 503 when Ticketing client receives malformed envelope or network error', async () => {
    const client = new TicketingClientService(makeConfig());
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: false }),
    } as unknown as Response);

    await expect(
      client.syncSessionInventory([
        { sessionId: SESSION_ID, seats: [{ seatId: SEAT_ID, rowLabel: 'A', seatNumber: 1 }] },
      ]),
    ).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
    });

    jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(
      client.closeSessionSales([{ sessionId: SESSION_ID }], 'EVENT_CANCELLED'),
    ).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
    });
  });

  it('retires uncommitted session inventory if PUBLISHED createSession fails after sync was sent', async () => {
    const ticketingClient = {
      syncSessionInventory: jest.fn(async () => undefined),
      closeSessionSales: jest.fn(async () => undefined),
      retireSessionInventory: jest.fn(async () => undefined),
    } as unknown as TicketingClientService;

    const tx = {
      $queryRaw: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce([{ id: EVENT_ID, tenant_id: TENANT_ID, status: 'PUBLISHED' }])
        .mockResolvedValueOnce([
          { id: VENUE_ID, tenant_id: TENANT_ID, is_catalog: false, is_active: true },
        ])
        .mockResolvedValueOnce([{ id: SLOT_ID, is_active: true }]),
      seat: {
        count: jest.fn(async () => 1),
        findMany: jest.fn(async () => [{ id: SEAT_ID, rowLabel: 'A', seatNumber: 1 }]),
      },
      session: {
        create: jest.fn(async () => ({
          id: SESSION_ID,
          eventId: EVENT_ID,
          venueId: VENUE_ID,
          timeSlotId: SLOT_ID,
          sessionDate: new Date('2026-12-30T00:00:00.000Z'),
          ticketPrice: 50000n,
          status: 'SCHEDULED',
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
      },
    };

    const prisma = {
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => {
        await cb(tx);
        throw new Error('simulated commit failure');
      }),
      session: {
        findUnique: jest.fn(async () => null),
      },
    } as unknown as PrismaService;

    await expect(
      new SessionsService(prisma, ticketingClient).createSession(TENANT_ID, EVENT_ID, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '50000',
      }),
    ).rejects.toThrow('simulated commit failure');

    expect(ticketingClient.syncSessionInventory).toHaveBeenCalledTimes(1);
    expect(ticketingClient.retireSessionInventory).toHaveBeenCalledWith(
      expect.any(String),
      [{ seatId: SEAT_ID, rowLabel: 'A', seatNumber: 1 }],
      'SESSION_NOT_COMMITTED',
    );
  });

  it('returns only PUBLISHED events and SCHEDULED sessions on public catalog reads', async () => {
    const prisma = {
      $transaction: jest.fn(async () => [
        [
          {
            id: EVENT_ID,
            tenantId: TENANT_ID,
            title: 'Gala Night',
            description: 'Live concert',
            category: 'CONCERT',
            status: 'PUBLISHED',
            createdAt: new Date(),
            updatedAt: new Date(),
            sessions: [{ sessionDate: new Date('2026-12-31T00:00:00.000Z') }],
          },
        ],
        1,
      ]),
      event: {
        findMany: jest.fn(),
        count: jest.fn(),
        findFirst: jest.fn(async () => null),
      },
    } as unknown as PrismaService;

    const service = new EventsService(prisma, {
      syncSessionInventory: jest.fn(),
      closeSessionSales: jest.fn(),
      retireSessionInventory: jest.fn(),
    } as unknown as TicketingClientService);

    const list = await service.listPublishedEvents({ page: 1, limit: 10 });
    expect(list.total).toBe(1);
    expect(list.items[0].status).toBe('PUBLISHED');
    expect(list.items[0].startsAtDate).toBe('2026-12-31');

    await expect(service.getPublishedEvent(EVENT_ID)).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.EVENT_NOT_FOUND,
    });
  });

  it('returns read-only ticketing context with string ticketPrice and rejects missing session with 404', async () => {
    const prisma = {
      session: {
        findUnique: jest
          .fn<() => Promise<unknown>>()
          .mockResolvedValueOnce({
            id: SESSION_ID,
            sessionDate: new Date('2026-12-31T00:00:00.000Z'),
            ticketPrice: 9007199254740993n,
            status: 'SCHEDULED',
            event: {
              id: EVENT_ID,
              tenantId: TENANT_ID,
              title: 'Gala Night',
              category: 'CONCERT',
              status: 'PUBLISHED',
            },
            venue: { id: VENUE_ID, name: 'Main Hall' },
            timeSlot: {
              id: SLOT_ID,
              startsAt: new Date('1970-01-01T18:30:00.000Z'),
              endsAt: new Date('1970-01-01T20:30:00.000Z'),
            },
          })
          .mockResolvedValueOnce(null),
      },
    } as unknown as PrismaService;

    const service = new SessionsService(prisma, {
      syncSessionInventory: jest.fn(),
      closeSessionSales: jest.fn(),
      retireSessionInventory: jest.fn(),
    } as unknown as TicketingClientService);

    const ctx = await service.getTicketingContext(SESSION_ID);
    expect(ctx).toEqual({
      sessionId: SESSION_ID,
      eventId: EVENT_ID,
      tenantId: TENANT_ID,
      eventTitle: 'Gala Night',
      eventCategory: 'CONCERT',
      ticketPrice: '9007199254740993',
      eventStatus: 'PUBLISHED',
      sessionStatus: 'SCHEDULED',
      venueId: VENUE_ID,
      venueName: 'Main Hall',
      timeSlotId: SLOT_ID,
      slotDate: '2026-12-31',
      startTime: '18:30',
      endTime: '20:30',
    });

    await expect(service.getTicketingContext(SESSION_ID)).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.SESSION_NOT_FOUND,
    });
  });
});

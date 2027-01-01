import { jest } from '@jest/globals';
import { HttpStatus, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Reflector } from '@nestjs/core';
import type { JwtService } from '@nestjs/jwt';
import { InternalServiceKeyGuard } from '../../src/auth/guards/internal-service-key.guard.js';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard.js';
import { TenantAccessGuard } from '../../src/auth/guards/tenant-access.guard.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import { EventManagementClientService } from '../../src/event-management-client/event-management-client.service.js';
import {
  INTERNAL_SERVICE_KEY_HEADER,
  IdentityClientService,
} from '../../src/identity-client/identity-client.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const TENANT_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

function makeConfig() {
  const cfg: AppEnvConfig = {
    NODE_ENV: 'test',
    TICKETING_PORT: 3003,
    TICKETING_DATABASE_URL: 'postgresql://u:p@localhost:5434/ticketing_db_test',
    JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
    INTERNAL_SERVICE_KEY: 'test-internal-key-at-least-32-chars',
    IDENTITY_SERVICE_URL: 'http://identity:3001',
    EVENT_MANAGEMENT_SERVICE_URL: 'http://event:3002',
    SERVICE_HTTP_TIMEOUT_MS: 200,
    RABBITMQ_URL: 'amqp://u:p@localhost:5672',
    CORS_ORIGINS: [],
    SWAGGER_ENABLED: false,
  };
  return {
    get: (key: keyof AppEnvConfig) => cfg[key],
  } as unknown as ConfigService<AppEnvConfig, true>;
}

describe('Ticketing auth guards and downstream HTTP clients', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('verifies internal service key timing-safely', () => {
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
    expect(() => guard.canActivate(makeCtx('bad'))).toThrow(
      expect.objectContaining({ status: HttpStatus.UNAUTHORIZED }),
    );
  });

  it('enforces live Identity /auth/me check in JwtAuthGuard (active, suspended, sub mismatch)', async () => {
    const reflector = {
      getAllAndOverride: jest.fn(() => false),
    } as unknown as Reflector;
    const jwtService = {
      verifyAsync: jest.fn(async () => ({ sub: USER_ID, systemRole: 'USER' })),
    } as unknown as JwtService;

    const req = { headers: { authorization: 'Bearer valid-jwt' } } as Record<string, unknown>;
    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;

    const activeIdentity = {
      getCurrentUser: jest.fn(async () => ({
        id: USER_ID,
        systemRole: 'USER',
        status: 'ACTIVE',
      })),
    } as unknown as IdentityClientService;
    expect(
      await new JwtAuthGuard(jwtService, makeConfig(), activeIdentity, reflector).canActivate(ctx),
    ).toBe(true);
    expect(req.user).toEqual({ id: USER_ID, systemRole: 'USER' });

    const suspendedIdentity = {
      getCurrentUser: jest.fn(async () => ({
        id: USER_ID,
        systemRole: 'USER',
        status: 'SUSPENDED',
      })),
    } as unknown as IdentityClientService;
    await expect(
      new JwtAuthGuard(jwtService, makeConfig(), suspendedIdentity, reflector).canActivate(ctx),
    ).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });

    const mismatchIdentity = {
      getCurrentUser: jest.fn(async () => ({
        id: OTHER_USER_ID,
        systemRole: 'USER',
        status: 'ACTIVE',
      })),
    } as unknown as IdentityClientService;
    await expect(
      new JwtAuthGuard(jwtService, makeConfig(), mismatchIdentity, reflector).canActivate(ctx),
    ).rejects.toMatchObject({ status: HttpStatus.UNAUTHORIZED });
  });

  it('allows valid OWNER/MANAGER through Ticketing TenantAccessGuard even when subscription is EXPIRED, while denying suspended tenant and non-member', async () => {
    const baseCtx = {
      tenantId: TENANT_ID,
      tenantStatus: 'ACTIVE' as const,
      isMember: true,
      memberRole: 'MANAGER' as const,
      subscriptionStatus: 'EXPIRED' as const,
      startsAt: null,
      endsAt: null,
      planId: 'p1',
      planName: 'Basic',
      maxActiveEvents: 0,
      maxCampaignsPerMonth: 0,
    };
    const makeCtx = () =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({
            user: { id: USER_ID, systemRole: 'USER' },
            params: { tenantId: TENANT_ID },
          }),
        }),
      }) as unknown as ExecutionContext;

    const expiredGuard = new TenantAccessGuard({
      getTenantContext: jest.fn(async () => baseCtx),
    } as unknown as IdentityClientService);
    await expect(expiredGuard.canActivate(makeCtx())).resolves.toBe(true);

    const suspendedGuard = new TenantAccessGuard({
      getTenantContext: jest.fn(async () => ({ ...baseCtx, tenantStatus: 'SUSPENDED' })),
    } as unknown as IdentityClientService);
    await expect(suspendedGuard.canActivate(makeCtx())).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.TENANT_SUSPENDED,
    });

    const nonMemberGuard = new TenantAccessGuard({
      getTenantContext: jest.fn(async () => ({ ...baseCtx, isMember: false })),
    } as unknown as IdentityClientService);
    await expect(nonMemberGuard.canActivate(makeCtx())).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.TENANT_ACCESS_DENIED,
    });
  });

  it('fails closed on Event Management outage, invalid payload, and parses pending-op / salesEligible fields', async () => {
    const client = new EventManagementClientService(makeConfig());

    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({}),
    } as unknown as Response);
    await expect(client.getSessionTicketingContext(SESSION_ID)).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.SESSION_NOT_FOUND,
    });

    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { sessionId: SESSION_ID } }),
    } as unknown as Response);
    await expect(client.getSessionTicketingContext(SESSION_ID)).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
    });

    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          sessionId: SESSION_ID,
          eventId: '55555555-5555-4555-8555-555555555555',
          tenantId: TENANT_ID,
          eventTitle: 'Concert',
          eventCategory: 'CONCERT',
          ticketPrice: '150000',
          eventStatus: 'PUBLISHED',
          sessionStatus: 'SCHEDULED',
          eventPendingOperation: 'CANCEL',
          sessionPendingOperation: null,
          sessionRevision: 1,
          salesEligible: false,
          venueId: '77777777-7777-4777-8777-777777777777',
          venueName: 'Hall',
          timeSlotId: '88888888-8888-4888-8888-888888888888',
          slotDate: '2026-12-31',
          startTime: '19:00',
          endTime: '21:00',
        },
      }),
    } as unknown as Response);
    const parsed = await client.getSessionTicketingContext(SESSION_ID);
    expect(parsed.eventPendingOperation).toBe('CANCEL');
    expect(parsed.sessionRevision).toBe(1);
    expect(parsed.salesEligible).toBe(false);

    for (const badRevision of [undefined, 0, -1, 1.5, '2']) {
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            sessionId: SESSION_ID,
            eventId: '55555555-5555-4555-8555-555555555555',
            tenantId: TENANT_ID,
            eventTitle: 'Concert',
            eventCategory: 'CONCERT',
            ticketPrice: '150000',
            eventStatus: 'PUBLISHED',
            sessionStatus: 'SCHEDULED',
            eventPendingOperation: null,
            sessionPendingOperation: null,
            ...(badRevision === undefined ? {} : { sessionRevision: badRevision }),
            salesEligible: true,
            venueId: '77777777-7777-4777-8777-777777777777',
            venueName: 'Hall',
            timeSlotId: '88888888-8888-4888-8888-888888888888',
            slotDate: '2026-12-31',
            startTime: '19:00',
            endTime: '21:00',
          },
        }),
      } as unknown as Response);
      await expect(client.getSessionTicketingContext(SESSION_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
      });
    }

    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          sessionId: SESSION_ID,
          eventId: '55555555-5555-4555-8555-555555555555',
          tenantId: TENANT_ID,
          eventTitle: 'Concert',
          eventCategory: 'CONCERT',
          ticketPrice: '150000',
          eventStatus: 'PUBLISHED',
          sessionStatus: 'SCHEDULED',
          eventPendingOperation: null,
          sessionPendingOperation: 'UPDATE',
          sessionRevision: 2,
          salesEligible: false,
          venueId: '77777777-7777-4777-8777-777777777777',
          venueName: 'Hall',
          timeSlotId: '88888888-8888-4888-8888-888888888888',
          slotDate: '2026-12-31',
          startTime: '19:00',
          endTime: '21:00',
        },
      }),
    } as unknown as Response);
    const updatePending = await client.getSessionTicketingContext(SESSION_ID);
    expect(updatePending.sessionPendingOperation).toBe('UPDATE');
    expect(updatePending.sessionRevision).toBe(2);

    jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network down'));
    await expect(client.getSessionTicketingContext(SESSION_ID)).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EVENT_MANAGEMENT_SERVICE_UNAVAILABLE,
    });
  });

  it('parses array envelope in listTenantEventsForAnalytics with a single request', async () => {
    const client = new EventManagementClientService(makeConfig());
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            title: 'Zero Sales Concert',
            category: 'CONCERT',
            status: 'PUBLISHED',
          },
        ],
      }),
    } as unknown as Response);

    const events = await client.listTenantEventsForAnalytics(TENANT_ID, 'Bearer jwt-token');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toBe(
      `http://event:3002/api/v1/tenants/${TENANT_ID}/events`,
    );
    expect(events).toEqual([
      {
        id: '55555555-5555-4555-8555-555555555555',
        title: 'Zero Sales Concert',
        category: 'CONCERT',
        status: 'PUBLISHED',
      },
    ]);
  });

  it('fetches authoritative tenant sessions by date range and filters out cross-tenant rows', async () => {
    const client = new EventManagementClientService(makeConfig());
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          sessions: [
            {
              sessionId: SESSION_ID,
              eventId: '55555555-5555-4555-8555-555555555555',
              tenantId: TENANT_ID,
              eventTitle: 'Own Event',
              eventCategory: 'CONCERT',
              eventStatus: 'PUBLISHED',
              sessionStatus: 'SCHEDULED',
              salesStartAt: null,
              venueId: '77777777-7777-4777-8777-777777777777',
              venueName: 'Hall A',
              venueCity: 'Tehran',
              timeSlotId: '88888888-8888-4888-8888-888888888888',
              slotDate: '2027-01-10',
              startTime: '14:00',
              endTime: '16:00',
            },
            {
              sessionId: '66666666-6666-4666-8666-666666666666',
              eventId: '55555555-5555-4555-8555-555555555555',
              tenantId: OTHER_USER_ID,
              eventTitle: 'Foreign Event',
              eventCategory: 'CONCERT',
              eventStatus: 'PUBLISHED',
              sessionStatus: 'SCHEDULED',
              salesStartAt: null,
              venueId: '77777777-7777-4777-8777-777777777777',
              venueName: 'Hall B',
              venueCity: 'Shiraz',
              timeSlotId: '88888888-8888-4888-8888-888888888888',
              slotDate: '2027-01-10',
              startTime: '16:00',
              endTime: '18:00',
            },
          ],
        },
      }),
    } as unknown as Response);

    const sessions = await client.listTenantSessionsByDateRange(
      TENANT_ID,
      '2027-01-01',
      '2027-01-31',
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toBe(
      'http://event:3002/api/v1/internal/sessions/tenant-by-date-range',
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0].sessionId).toBe(SESSION_ID);
    expect(sessions[0].eventStatus).toBe('PUBLISHED');
    expect(sessions[0].sessionStatus).toBe('SCHEDULED');
  });
});

import { jest } from '@jest/globals';
import { type ExecutionContext, HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard.js';
import { SystemRolesGuard } from '../../src/auth/guards/system-roles.guard.js';
import { TenantAccessGuard } from '../../src/auth/guards/tenant-access.guard.js';
import type { AuthenticatedRequest, VerifiedTenantContext } from '../../src/auth/jwt.types.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import { IdentityClientService } from '../../src/identity-client/identity-client.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';

function makeContext(request: Partial<AuthenticatedRequest>): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

function makeConfig(overrides: Partial<Record<keyof AppEnvConfig, unknown>> = {}) {
  const values: Record<string, unknown> = {
    JWT_SECRET: 'test-jwt-secret-key-min-32-characters',
    IDENTITY_SERVICE_URL: 'http://identity.test:3001',
    INTERNAL_SERVICE_KEY: 'test-internal-service-key-min-32-chars',
    SERVICE_HTTP_TIMEOUT_MS: 2000,
    ...overrides,
  };
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService<AppEnvConfig, true>;
}

const validTenantContext: VerifiedTenantContext = {
  tenantId: TENANT_ID,
  tenantStatus: 'ACTIVE',
  isMember: true,
  memberRole: 'OWNER',
  subscriptionStatus: 'ACTIVE',
  startsAt: '2026-12-01T00:00:00.000Z',
  endsAt: '2027-01-01T00:00:00.000Z',
  planId: '33333333-3333-4333-8333-333333333333',
  planName: 'Professional',
  maxActiveEvents: 10,
  maxCampaignsPerMonth: 1000,
};

describe('Auth guards & IdentityClientService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('JwtAuthGuard', () => {
    it('rejects missing bearer token with 401', async () => {
      const guard = new JwtAuthGuard(
        { verifyAsync: jest.fn() } as unknown as JwtService,
        makeConfig(),
        new Reflector(),
      );
      await expect(guard.canActivate(makeContext({ headers: {} }))).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.UNAUTHORIZED,
      });
    });

    it('rejects invalid or expired token with 401', async () => {
      const verifyAsync = jest.fn(async () => {
        throw new Error('jwt expired');
      });
      const guard = new JwtAuthGuard(
        { verifyAsync } as unknown as JwtService,
        makeConfig(),
        new Reflector(),
      );

      await expect(
        guard.canActivate(makeContext({ headers: { authorization: 'Bearer bad.token' } })),
      ).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.UNAUTHORIZED,
      });
      expect(verifyAsync).toHaveBeenCalledWith('bad.token', {
        secret: 'test-jwt-secret-key-min-32-characters',
        algorithms: ['HS256'],
      });
    });

    it('accepts valid signed JWT and populates request.user', async () => {
      const verifyAsync = jest.fn(async () => ({
        sub: USER_ID,
        systemRole: 'PLATFORM_ADMIN',
      }));
      const guard = new JwtAuthGuard(
        { verifyAsync } as unknown as JwtService,
        makeConfig(),
        new Reflector(),
      );
      const req: Partial<AuthenticatedRequest> = {
        headers: { authorization: 'Bearer valid.jwt.token' },
      };
      await expect(guard.canActivate(makeContext(req))).resolves.toBe(true);
      expect(req.user).toEqual({ id: USER_ID, systemRole: 'PLATFORM_ADMIN' });
    });
  });

  describe('SystemRolesGuard', () => {
    it('rejects non-admin user attempting PLATFORM_ADMIN endpoint with 403', () => {
      const reflector = {
        getAllAndOverride: jest.fn(() => ['PLATFORM_ADMIN']),
      } as unknown as Reflector;
      const guard = new SystemRolesGuard(reflector);
      expect(() =>
        guard.canActivate(makeContext({ user: { id: USER_ID, systemRole: 'USER' } })),
      ).toThrow(AppException);
      try {
        guard.canActivate(makeContext({ user: { id: USER_ID, systemRole: 'USER' } }));
      } catch (err) {
        expect((err as AppException).getStatus()).toBe(HttpStatus.FORBIDDEN);
        expect((err as AppException).code).toBe(ERROR_CODES.INSUFFICIENT_SYSTEM_ROLE);
      }
    });

    it('allows PLATFORM_ADMIN user', () => {
      const reflector = {
        getAllAndOverride: jest.fn(() => ['PLATFORM_ADMIN']),
      } as unknown as Reflector;
      const guard = new SystemRolesGuard(reflector);
      expect(
        guard.canActivate(makeContext({ user: { id: USER_ID, systemRole: 'PLATFORM_ADMIN' } })),
      ).toBe(true);
    });
  });

  describe('TenantAccessGuard', () => {
    const makeGuard = (ctxOrError: VerifiedTenantContext | Error) => {
      const getTenantContext = jest.fn(async () => {
        if (ctxOrError instanceof Error) throw ctxOrError;
        return ctxOrError;
      });
      return new TenantAccessGuard({
        getTenantContext,
      } as unknown as IdentityClientService);
    };

    it('allows active member OWNER/MANAGER with ACTIVE tenant and ACTIVE subscription', async () => {
      const guard = makeGuard(validTenantContext);
      const req: Partial<AuthenticatedRequest> = {
        user: { id: USER_ID, systemRole: 'USER' },
        params: { tenantId: TENANT_ID },
      };
      await expect(guard.canActivate(makeContext(req))).resolves.toBe(true);
      expect(req.tenantContext).toEqual(validTenantContext);
    });

    it('rejects suspended tenant, non-member, and EXPIRED subscription even if maxActiveEvents > 0', async () => {
      const suspendedGuard = makeGuard({ ...validTenantContext, tenantStatus: 'SUSPENDED' });
      await expect(
        suspendedGuard.canActivate(
          makeContext({ user: { id: USER_ID, systemRole: 'USER' }, params: { tenantId: TENANT_ID } }),
        ),
      ).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN, code: ERROR_CODES.TENANT_SUSPENDED });

      const nonMemberGuard = makeGuard({ ...validTenantContext, isMember: false });
      await expect(
        nonMemberGuard.canActivate(
          makeContext({ user: { id: USER_ID, systemRole: 'USER' }, params: { tenantId: TENANT_ID } }),
        ),
      ).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN, code: ERROR_CODES.TENANT_ACCESS_DENIED });

      const expiredSubGuard = makeGuard({
        ...validTenantContext,
        subscriptionStatus: 'EXPIRED',
        maxActiveEvents: 10,
      });
      await expect(
        expiredSubGuard.canActivate(
          makeContext({ user: { id: USER_ID, systemRole: 'USER' }, params: { tenantId: TENANT_ID } }),
        ),
      ).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN, code: ERROR_CODES.SUBSCRIPTION_INACTIVE });
    });

    it('rejects invalid member role', async () => {
      const guard = makeGuard({ ...validTenantContext, memberRole: null });
      await expect(
        guard.canActivate(
          makeContext({ user: { id: USER_ID, systemRole: 'USER' }, params: { tenantId: TENANT_ID } }),
        ),
      ).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN, code: ERROR_CODES.INSUFFICIENT_TENANT_ROLE });
    });
  });

  describe('IdentityClientService', () => {
    it('sends internal key header and parses valid Identity response envelope', async () => {
      const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, data: validTenantContext, message: 'OK' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      const client = new IdentityClientService(makeConfig());
      const result = await client.getTenantContext(TENANT_ID, USER_ID);

      expect(result).toEqual(validTenantContext);
      expect(fetchMock).toHaveBeenCalledWith(
        `http://identity.test:3001/api/v1/internal/tenants/${TENANT_ID}/context`,
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'x-internal-service-key': 'test-internal-service-key-min-32-chars',
          }),
          body: JSON.stringify({ userId: USER_ID }),
        }),
      );
    });

    it('returns 404 TENANT_NOT_FOUND when Identity reports unknown tenant', async () => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false }), { status: 404 }),
      );
      const client = new IdentityClientService(makeConfig());
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.NOT_FOUND,
        code: ERROR_CODES.TENANT_NOT_FOUND,
      });
    });

    it('fails closed with 503 on network error, timeout, 500, or malformed envelope', async () => {
      const client = new IdentityClientService(makeConfig());

      // Network error
      jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });

      // Timeout (AbortError)
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(abortErr);
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });

      // Identity 500
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('error', { status: 500 }));
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });

      // Malformed envelope
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, data: {} }), { status: 200 }),
      );
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
    });
  });
});

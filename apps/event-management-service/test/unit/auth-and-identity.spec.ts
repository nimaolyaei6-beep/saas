import { jest } from '@jest/globals';
import { type ExecutionContext, HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard.js';
import { SystemRolesGuard } from '../../src/auth/guards/system-roles.guard.js';
import { TenantAccessGuard } from '../../src/auth/guards/tenant-access.guard.js';
import type {
  AuthenticatedRequest,
  VerifiedIdentityUser,
  VerifiedTenantContext,
} from '../../src/auth/jwt.types.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import { IdentityClientService } from '../../src/identity-client/identity-client.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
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

const activeAdminUser: VerifiedIdentityUser = {
  id: USER_ID,
  systemRole: 'PLATFORM_ADMIN',
  status: 'ACTIVE',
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

  describe('SystemRolesGuard (live Identity GET /api/v1/auth/me verification)', () => {
    const makeRoleGuard = (userOrError: VerifiedIdentityUser | Error) => {
      const reflector = {
        getAllAndOverride: jest.fn(() => ['PLATFORM_ADMIN']),
      } as unknown as Reflector;
      const getCurrentUser = jest.fn(async () => {
        if (userOrError instanceof Error) throw userOrError;
        return userOrError;
      });
      const guard = new SystemRolesGuard(reflector, {
        getCurrentUser,
      } as unknown as IdentityClientService);
      return { guard, getCurrentUser };
    };

    it('allows active PLATFORM_ADMIN verified live from Identity', async () => {
      const { guard, getCurrentUser } = makeRoleGuard(activeAdminUser);
      const req: Partial<AuthenticatedRequest> = {
        user: { id: USER_ID, systemRole: 'PLATFORM_ADMIN' },
        headers: { authorization: 'Bearer live.admin.jwt' },
      };
      await expect(guard.canActivate(makeContext(req))).resolves.toBe(true);
      expect(getCurrentUser).toHaveBeenCalledWith('live.admin.jwt');
    });

    it('denies with 403 when JWT claims PLATFORM_ADMIN but Identity reports role changed to USER', async () => {
      const { guard } = makeRoleGuard({
        id: USER_ID,
        systemRole: 'USER',
        status: 'ACTIVE',
      });
      await expect(
        guard.canActivate(
          makeContext({
            user: { id: USER_ID, systemRole: 'PLATFORM_ADMIN' },
            headers: { authorization: 'Bearer stale.admin.jwt' },
          }),
        ),
      ).rejects.toMatchObject({
        status: HttpStatus.FORBIDDEN,
        code: ERROR_CODES.INSUFFICIENT_SYSTEM_ROLE,
      });
    });

    it('denies with 403 when Identity reports user account is SUSPENDED/inactive', async () => {
      const { guard } = makeRoleGuard({
        id: USER_ID,
        systemRole: 'PLATFORM_ADMIN',
        status: 'SUSPENDED',
      });
      await expect(
        guard.canActivate(
          makeContext({
            user: { id: USER_ID, systemRole: 'PLATFORM_ADMIN' },
            headers: { authorization: 'Bearer suspended.admin.jwt' },
          }),
        ),
      ).rejects.toMatchObject({
        status: HttpStatus.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
      });
    });

    it('fails closed with 401 when Identity user id mismatches JWT subject or token missing', async () => {
      const { guard } = makeRoleGuard({
        id: OTHER_USER_ID,
        systemRole: 'PLATFORM_ADMIN',
        status: 'ACTIVE',
      });
      await expect(
        guard.canActivate(
          makeContext({
            user: { id: USER_ID, systemRole: 'PLATFORM_ADMIN' },
            headers: { authorization: 'Bearer mismatched.jwt' },
          }),
        ),
      ).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.UNAUTHORIZED,
      });

      await expect(
        guard.canActivate(
          makeContext({
            user: { id: USER_ID, systemRole: 'PLATFORM_ADMIN' },
            headers: {},
          }),
        ),
      ).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.UNAUTHORIZED,
      });
    });

    it('fails closed with 503 when Identity Service is unavailable', async () => {
      const { guard } = makeRoleGuard(
        new AppException(
          ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
          'Identity unavailable',
          HttpStatus.SERVICE_UNAVAILABLE,
        ),
      );
      await expect(
        guard.canActivate(
          makeContext({
            user: { id: USER_ID, systemRole: 'PLATFORM_ADMIN' },
            headers: { authorization: 'Bearer valid.jwt' },
          }),
        ),
      ).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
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

    it('allows active member OWNER/MANAGER even when subscription is EXPIRED (entitlement enforced at publishEvent)', async () => {
      const expiredSubGuard = makeGuard({
        ...validTenantContext,
        subscriptionStatus: 'EXPIRED',
        maxActiveEvents: 0,
      });
      const req: Partial<AuthenticatedRequest> = {
        user: { id: USER_ID, systemRole: 'USER' },
        params: { tenantId: TENANT_ID },
      };
      await expect(expiredSubGuard.canActivate(makeContext(req))).resolves.toBe(true);
      expect(req.tenantContext?.subscriptionStatus).toBe('EXPIRED');
    });

    it('rejects suspended tenant and non-member', async () => {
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
    it('sends internal key header and parses valid Identity tenant-context envelope', async () => {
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

    it('fails closed with 503 on network error, timeout, 500, or malformed tenant-context envelope', async () => {
      const client = new IdentityClientService(makeConfig());

      jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });

      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(abortErr);
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });

      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('error', { status: 500 }));
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });

      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, data: {} }), { status: 200 }),
      );
      await expect(client.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
    });

    it('calls GET /api/v1/auth/me with Bearer token and validates user profile payload', async () => {
      const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            message: 'Authenticated user profile retrieved',
            data: {
              id: USER_ID,
              fullName: 'Platform Admin',
              phone: '+989120000000',
              email: 'admin@example.com',
              systemRole: 'PLATFORM_ADMIN',
              status: 'ACTIVE',
              createdAt: '2026-12-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      const client = new IdentityClientService(makeConfig());
      const user = await client.getCurrentUser('secret.bearer.token');

      expect(user).toEqual(activeAdminUser);
      expect(fetchMock).toHaveBeenCalledWith(
        'http://identity.test:3001/api/v1/auth/me',
        expect.objectContaining({
          method: 'GET',
          headers: { Authorization: 'Bearer secret.bearer.token' },
        }),
      );
    });

    it('handles 401, 403, invalid JSON, malformed payload, and 500/network outage from GET /api/v1/auth/me', async () => {
      const client = new IdentityClientService(makeConfig());

      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 401 }));
      await expect(client.getCurrentUser('tok')).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.UNAUTHORIZED,
      });

      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 403 }));
      await expect(client.getCurrentUser('tok')).rejects.toMatchObject({
        status: HttpStatus.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
      });

      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('not-json', { status: 200 }));
      await expect(client.getCurrentUser('tok')).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });

      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, data: { id: 'not-a-uuid', systemRole: 'ADMIN', status: 'ACTIVE' } }),
          { status: 200 },
        ),
      );
      await expect(client.getCurrentUser('tok')).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });

      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('down', { status: 503 }));
      await expect(client.getCurrentUser('tok')).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
    });

    it('keeps timeout active through response.json() and clears timers on success, failure, and timeout for both methods', async () => {
      const clearTimeoutSpy = jest.spyOn(globalThis, 'clearTimeout');
      const shortClient = new IdentityClientService(makeConfig({ SERVICE_HTTP_TIMEOUT_MS: 30 }));

      // Helper returning a Response whose json() hangs until caller abort or forever.
      const makeHangingBodyResponse = () =>
        ({
          ok: true,
          status: 200,
          json: () => new Promise<unknown>(() => undefined),
        }) as unknown as Response;

      // 1. getTenantContext: timeout before headers
      clearTimeoutSpy.mockClear();
      jest.spyOn(globalThis, 'fetch').mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      );
      await expect(shortClient.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

      // 2. getTenantContext: timeout after headers while reading body
      clearTimeoutSpy.mockClear();
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeHangingBodyResponse());
      await expect(shortClient.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

      // 3. getTenantContext: normal success clears timer
      clearTimeoutSpy.mockClear();
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: validTenantContext }), { status: 200 }),
      );
      await expect(shortClient.getTenantContext(TENANT_ID, USER_ID)).resolves.toEqual(
        validTenantContext,
      );
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

      // 4. getTenantContext: malformed JSON clears timer
      clearTimeoutSpy.mockClear();
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('not-json', { status: 200 }),
      );
      await expect(shortClient.getTenantContext(TENANT_ID, USER_ID)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

      // 5. getCurrentUser: timeout before headers
      clearTimeoutSpy.mockClear();
      jest.spyOn(globalThis, 'fetch').mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      );
      await expect(shortClient.getCurrentUser('tok')).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

      // 6. getCurrentUser: timeout after headers while reading body
      clearTimeoutSpy.mockClear();
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeHangingBodyResponse());
      await expect(shortClient.getCurrentUser('tok')).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      });
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

      // 7. getCurrentUser: normal success clears timer
      clearTimeoutSpy.mockClear();
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: { id: USER_ID, systemRole: 'PLATFORM_ADMIN', status: 'ACTIVE' },
          }),
          { status: 200 },
        ),
      );
      await expect(shortClient.getCurrentUser('tok')).resolves.toEqual(activeAdminUser);
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

      // 8. getCurrentUser: 401 failure clears timer
      clearTimeoutSpy.mockClear();
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 401 }));
      await expect(shortClient.getCurrentUser('tok')).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.UNAUTHORIZED,
      });
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    });
  });
});

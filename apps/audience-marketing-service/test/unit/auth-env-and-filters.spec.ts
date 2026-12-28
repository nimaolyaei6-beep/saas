import { describe, expect, it, jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { TenantAccessGuard } from '../../src/auth/guards/tenant-access.guard.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter.js';
import { timingSafeSecretEqual } from '../../src/common/utils/secret-compare.util.js';
import { validateEnv } from '../../src/config/env.validation.js';
import { assertSafeAudienceTestDatabaseUrl } from '../helpers/test-db.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const USER_1 = '22222222-2222-4222-8222-222222222222';

function makeContext(request: Record<string, unknown>) {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as never;
}

describe('Environment validation, auth guards, test-db guard, and exception filter', () => {
  it('validates required env vars and rejects weak production secrets', () => {
    const valid = validateEnv({
      NODE_ENV: 'development',
      AUDIENCE_PORT: '3004',
      AUDIENCE_DATABASE_URL: 'postgresql://audience_app:pass@localhost:5435/audience_db',
      JWT_SECRET: 'abcdefghijklmnopqrstuvwxyz0123456789',
      INTERNAL_SERVICE_KEY: 'zyxwvutsrqponmlkjihgfedcba9876543210',
      IDENTITY_SERVICE_URL: 'http://localhost:3001/',
      EVENT_MANAGEMENT_SERVICE_URL: 'http://localhost:3002/',
      TICKETING_SERVICE_URL: 'http://localhost:3003/',
      RABBITMQ_URL: 'amqp://user:pass@localhost:5672',
    });
    expect(valid.AUDIENCE_PORT).toBe(3004);
    expect(valid.IDENTITY_SERVICE_URL).toBe('http://localhost:3001');
    expect(valid.TICKETING_SERVICE_URL).toBe('http://localhost:3003');

    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        AUDIENCE_DATABASE_URL: 'postgresql://audience_app:pass@localhost:5435/audience_db',
        JWT_SECRET: 'change_me_to_something_very_long_1234567890',
        INTERNAL_SERVICE_KEY: 'zyxwvutsrqponmlkjihgfedcba9876543210',
        IDENTITY_SERVICE_URL: 'http://localhost:3001',
        EVENT_MANAGEMENT_SERVICE_URL: 'http://localhost:3002',
        TICKETING_SERVICE_URL: 'http://localhost:3003',
        RABBITMQ_URL: 'amqp://user:pass@localhost:5672',
      }),
    ).toThrow();
  });

  it('enforces TenantAccessGuard active tenant, membership, and OWNER/MANAGER roles', async () => {
    const identityClient = {
      getTenantContext: jest.fn(async () => ({
        tenantId: TENANT_A,
        tenantStatus: 'ACTIVE',
        isMember: false,
        memberRole: null,
        subscriptionStatus: null,
        startsAt: null,
        endsAt: null,
        planId: null,
        planName: null,
        maxActiveEvents: null,
        maxCampaignsPerMonth: null,
      })),
    };
    const guard = new TenantAccessGuard(identityClient as never);

    await expect(
      guard.canActivate(
        makeContext({
          user: { id: USER_1, systemRole: 'USER' },
          params: { tenantId: TENANT_A },
        }),
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.TENANT_ACCESS_DENIED });

    identityClient.getTenantContext.mockResolvedValueOnce({
      tenantId: TENANT_A,
      tenantStatus: 'SUSPENDED',
      isMember: true,
      memberRole: 'OWNER',
      subscriptionStatus: 'ACTIVE',
      startsAt: null,
      endsAt: null,
      planId: null,
      planName: null,
      maxActiveEvents: null,
      maxCampaignsPerMonth: null,
    } as never);

    await expect(
      guard.canActivate(
        makeContext({
          user: { id: USER_1, systemRole: 'USER' },
          params: { tenantId: TENANT_A },
        }),
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.TENANT_SUSPENDED });

    identityClient.getTenantContext.mockResolvedValueOnce({
      tenantId: TENANT_A,
      tenantStatus: 'ACTIVE',
      isMember: true,
      memberRole: 'MANAGER',
      subscriptionStatus: 'EXPIRED',
      startsAt: null,
      endsAt: null,
      planId: null,
      planName: null,
      maxActiveEvents: null,
      maxCampaignsPerMonth: null,
    } as never);

    const request = {
      user: { id: USER_1, systemRole: 'USER' },
      params: { tenantId: TENANT_A },
      tenantContext: undefined,
    };
    expect(await guard.canActivate(makeContext(request))).toBe(true);
    expect(request.tenantContext).toBeDefined();
  });

  it('compares internal service secrets in constant time', () => {
    expect(timingSafeSecretEqual('abc123456', 'abc123456')).toBe(true);
    expect(timingSafeSecretEqual('abc123456', 'abc123457')).toBe(false);
    expect(timingSafeSecretEqual('', 'abc123456')).toBe(false);
    expect(timingSafeSecretEqual(undefined, 'abc123456')).toBe(false);
  });

  it('maps Express entity.too.large to HTTP 413 PAYLOAD_TOO_LARGE', () => {
    const filter = new AllExceptionsFilter();
    const json = jest.fn();
    const status = jest.fn((_code: number) => ({ json }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ method: 'POST', originalUrl: '/api/v1/tenants/x/segments' }),
      }),
    };

    filter.catch({ type: 'entity.too.large', status: 413 }, host as never);
    expect(status).toHaveBeenCalledWith(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({
          code: ERROR_CODES.PAYLOAD_TOO_LARGE,
        }),
      }),
    );
  });

  it('refuses non-_test database URLs in Audience test-db guard', () => {
    expect(
      assertSafeAudienceTestDatabaseUrl(
        'postgresql://audience_app:pass@localhost:5435/audience_db_test?schema=public',
      ),
    ).toBe('audience_db_test');
    expect(() =>
      assertSafeAudienceTestDatabaseUrl(
        'postgresql://audience_app:pass@localhost:5435/audience_db?schema=public',
      ),
    ).toThrow();
    expect(() => assertSafeAudienceTestDatabaseUrl(undefined)).toThrow();
  });
});

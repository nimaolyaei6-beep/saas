import { jest } from '@jest/globals';
import { HttpStatus, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { seedPlans, seedPlatformAdmin, validateSeedEnv } from '../../prisma/seed.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import { InternalServiceKeyGuard } from '../../src/internal/guards/internal-service-key.guard.js';
import type { AppEnvConfig } from '../../src/config/env.validation.js';

function makeValidSeedEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    IDENTITY_DATABASE_URL: 'postgresql://app:pass@127.0.0.1:5432/identity_db?schema=public',
    PLATFORM_ADMIN_NAME: 'Platform Admin',
    PLATFORM_ADMIN_PHONE: '09120000000',
    PLATFORM_ADMIN_PASSWORD: 'StrongAdminPassword!123',
    SEED_PLAN_BASIC_PRICE: '100000',
    SEED_PLAN_BASIC_MAX_ACTIVE_EVENTS: '5',
    SEED_PLAN_BASIC_MAX_CAMPAIGNS_PER_MONTH: '10',
    ...overrides,
  };
}

describe('Identity seed validation and internal auth guard', () => {
  it('accepts valid host URL or URL-encoded Docker POSTGRES_* variables', () => {
    const hostCfg = validateSeedEnv(makeValidSeedEnv());
    expect(hostCfg.admin.phone).toBe('+989120000000');
    expect(hostCfg.plans).toHaveLength(1);
    expect(hostCfg.plans[0].name).toBe('Basic');

    const dockerCfg = validateSeedEnv(
      makeValidSeedEnv({
        IDENTITY_DATABASE_URL: undefined,
        POSTGRES_HOST: 'identity-postgres',
        POSTGRES_PORT: '5432',
        POSTGRES_USER: 'id@user',
        POSTGRES_PASSWORD: 'p@ss:w/ord#1',
        POSTGRES_DB: 'identity_db',
      }),
    );
    expect(dockerCfg.databaseUrl).toContain('id%40user:p%40ss%3Aw%2Ford%231@identity-postgres:5432/identity_db');
  });

  it('fails loudly on missing/weak mandatory vars or partially configured optional plans', () => {
    expect(() => validateSeedEnv(makeValidSeedEnv({ PLATFORM_ADMIN_PASSWORD: 'shortPw!' }))).toThrow(
      /at least 12 characters/,
    );
    expect(() => validateSeedEnv(makeValidSeedEnv({ SEED_PLAN_BASIC_PRICE: undefined }))).toThrow(
      /SEED_PLAN_BASIC_PRICE/,
    );
    expect(() =>
      validateSeedEnv(
        makeValidSeedEnv({
          SEED_PLAN_PRO_PRICE: '250000',
          SEED_PLAN_PRO_MAX_ACTIVE_EVENTS: undefined,
          SEED_PLAN_PRO_MAX_CAMPAIGNS_PER_MONTH: undefined,
        }),
      ),
    ).toThrow(/SEED_PLAN_PRO_MAX_ACTIVE_EVENTS/);
  });

  it('rejects regular USER or suspended PLATFORM_ADMIN during seedPlatformAdmin and stays idempotent for ACTIVE admin', async () => {
    const admin = {
      fullName: 'Platform Admin',
      phone: '+989120000000',
      password: 'StrongAdminPassword!123',
    };

    const userUpdate = jest.fn();
    const userCreate = jest.fn();

    await expect(
      seedPlatformAdmin(
        {
          user: {
            findUnique: jest.fn(async () => ({ id: 'u1', systemRole: 'USER', status: 'ACTIVE' })),
            update: userUpdate,
            create: userCreate,
          },
        } as unknown as PrismaClient,
        admin,
      ),
    ).rejects.toThrow(/non-admin user.*Refusing to auto-promote/i);

    await expect(
      seedPlatformAdmin(
        {
          user: {
            findUnique: jest.fn(async () => ({
              id: 'u2',
              systemRole: 'PLATFORM_ADMIN',
              status: 'SUSPENDED',
            })),
            update: userUpdate,
            create: userCreate,
          },
        } as unknown as PrismaClient,
        admin,
      ),
    ).rejects.toThrow(/SUSPENDED/i);

    await expect(
      seedPlatformAdmin(
        {
          user: {
            findUnique: jest.fn(async () => ({
              id: 'u3',
              systemRole: 'PLATFORM_ADMIN',
              status: 'ACTIVE',
            })),
            update: userUpdate,
            create: userCreate,
          },
        } as unknown as PrismaClient,
        admin,
      ),
    ).resolves.toBeUndefined();

    expect(userUpdate).not.toHaveBeenCalled();
    expect(userCreate).not.toHaveBeenCalled();
  });

  it('rejects inactive existing Basic plan in seedPlans and idempotently skips active plan', async () => {
    const planCreate = jest.fn();
    const planUpdate = jest.fn();
    const plans = [
      { name: 'Basic', price: 100000, maxActiveEvents: 5, maxCampaignsPerMonth: 10 },
    ];

    await expect(
      seedPlans(
        {
          plan: {
            findUnique: jest.fn(async () => ({ id: 'p1', status: 'INACTIVE' })),
            create: planCreate,
            update: planUpdate,
          },
        } as unknown as PrismaClient,
        plans,
      ),
    ).rejects.toThrow(/Basic.*INACTIVE/i);

    await expect(
      seedPlans(
        {
          plan: {
            findUnique: jest.fn(async () => ({ id: 'p1', status: 'ACTIVE' })),
            create: planCreate,
            update: planUpdate,
          },
        } as unknown as PrismaClient,
        plans,
      ),
    ).resolves.toBeUndefined();

    expect(planCreate).not.toHaveBeenCalled();
    expect(planUpdate).not.toHaveBeenCalled();
  });

  it('verifies InternalServiceKeyGuard throws AppException(401) for missing/invalid keys and accepts exact match', () => {
    const guard = new InternalServiceKeyGuard({
      get: () => 'ab7f8e9d0c1b2a3f4e5d6c7b8a9f0e1d',
    } as unknown as ConfigService<AppEnvConfig, true>);

    const makeCtx = (key?: string): ExecutionContext =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({
            headers: key ? { 'x-internal-service-key': key } : {},
          }),
        }),
      }) as unknown as ExecutionContext;

    for (const ctx of [makeCtx(), makeCtx('wrong-key')]) {
      let caught: unknown;
      try {
        guard.canActivate(ctx);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AppException);
      expect(caught).toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        code: ERROR_CODES.INVALID_INTERNAL_SERVICE_KEY,
      });
    }

    expect(guard.canActivate(makeCtx('ab7f8e9d0c1b2a3f4e5d6c7b8a9f0e1d'))).toBe(true);
  });
});

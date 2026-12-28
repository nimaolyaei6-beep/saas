import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ExecutionContext } from '@nestjs/common';
import { validateSeedEnv } from '../../prisma/seed.js';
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

  it('verifies InternalServiceKeyGuard rejects missing or invalid keys and accepts exact match', () => {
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

    expect(() => guard.canActivate(makeCtx())).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(makeCtx('wrong-key'))).toThrow(UnauthorizedException);
    expect(guard.canActivate(makeCtx('ab7f8e9d0c1b2a3f4e5d6c7b8a9f0e1d'))).toBe(true);
  });
});

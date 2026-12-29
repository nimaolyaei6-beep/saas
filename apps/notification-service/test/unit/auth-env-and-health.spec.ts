import { describe, expect, it, jest } from '@jest/globals';
import { type ExecutionContext, HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Reflector } from '@nestjs/core';
import type { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard.js';
import { TenantAccessGuard } from '../../src/auth/guards/tenant-access.guard.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import {
  resolveNotificationDatabaseUrl,
  resolveRabbitMqUrl,
  validateEnv,
  type AppEnvConfig,
} from '../../src/config/env.validation.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { HealthController } from '../../src/health/health.controller.js';
import type { IdentityClientService } from '../../src/identity-client/identity-client.service.js';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const TENANT_1 = '22222222-2222-4222-8222-222222222222';

function makeContext(request: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

describe('Notification env validation', () => {
  const baseEnv = {
    NODE_ENV: 'development',
    NOTIFICATION_POSTGRES_HOST: 'localhost',
    NOTIFICATION_POSTGRES_PORT: '5436',
    NOTIFICATION_POSTGRES_USER: 'notification_app',
    NOTIFICATION_POSTGRES_PASSWORD: 'local-dev-db-value-123',
    NOTIFICATION_POSTGRES_DB: 'notification_db',
    JWT_SECRET: 'a-very-strong-jwt-signing-value-123456',
    INTERNAL_SERVICE_KEY: 'a-very-strong-internal-key-value-123456',
    IDENTITY_SERVICE_URL: 'http://localhost:3001',
    RABBITMQ_HOST: 'localhost',
    RABBITMQ_PORT: '5672',
    RABBITMQ_DEFAULT_USER: 'saas_broker',
    RABBITMQ_DEFAULT_PASS: 'broker-pass-value',
  };

  it('resolves DB and RabbitMQ URLs with safe URL encoding and defaults SMS_MOCK_SIMULATION_MODE to SUCCESS', () => {
    const resolved = validateEnv(baseEnv);
    expect(resolved.NOTIFICATION_PORT).toBe(3005);
    expect(resolved.SMS_MOCK_SIMULATION_MODE).toBe('SUCCESS');
    expect(resolved.NOTIFICATION_DATABASE_URL).toContain('localhost:5436/notification_db');
    expect(resolved.RABBITMQ_URL).toContain('amqp://saas_broker:');

    const encoded = resolveNotificationDatabaseUrl({
      NOTIFICATION_POSTGRES_HOST: 'notification-postgres',
      NOTIFICATION_POSTGRES_PORT: '5432',
      NOTIFICATION_POSTGRES_USER: 'app@user',
      NOTIFICATION_POSTGRES_PASSWORD: 'p@ss:word/1',
      NOTIFICATION_POSTGRES_DB: 'notification_db',
    });
    expect(encoded).toBe(
      'postgresql://app%40user:p%40ss%3Aword%2F1@notification-postgres:5432/notification_db?schema=public',
    );

    const encodedAmqp = resolveRabbitMqUrl({
      RABBITMQ_HOST: 'rabbitmq',
      RABBITMQ_PORT: '5672',
      RABBITMQ_DEFAULT_USER: 'u@1',
      RABBITMQ_DEFAULT_PASS: 'p/2',
      RABBITMQ_VHOST: 'notif_test',
    });
    expect(encodedAmqp).toBe('amqp://u%401:p%2F2@rabbitmq:5672/notif_test');
  });

  it('rejects invalid SMS_MOCK_SIMULATION_MODE and weak production secrets', () => {
    expect(() =>
      validateEnv({ ...baseEnv, SMS_MOCK_SIMULATION_MODE: 'RANDOM' }),
    ).toThrow(/SMS_MOCK_SIMULATION_MODE/);

    expect(() =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        JWT_SECRET: 'change_me_short',
      }),
    ).toThrow(/JWT_SECRET/);
  });
});

describe('JwtAuthGuard and TenantAccessGuard fail-closed security', () => {
  it('verifies HS256 JWT and checks live user status via Identity /auth/me', async () => {
    const jwtService = {
      verifyAsync: jest.fn(async () => ({ sub: USER_1, systemRole: 'USER' })),
    } as unknown as JwtService;
    const configService = {
      get: () => 'strong-test-key-0123456789abcdef',
    } as unknown as ConfigService<AppEnvConfig, true>;
    const reflector = {
      getAllAndOverride: () => false,
    } as unknown as Reflector;
    const identityClient = {
      getCurrentUser: jest.fn<IdentityClientService['getCurrentUser']>(async () => ({
        id: USER_1,
        systemRole: 'USER',
        status: 'ACTIVE',
      })),
    } as unknown as IdentityClientService & {
      getCurrentUser: jest.MockedFunction<IdentityClientService['getCurrentUser']>;
    };

    const guard = new JwtAuthGuard(
      jwtService,
      configService,
      identityClient,
      reflector,
    );

    const req: Record<string, unknown> = {
      headers: { authorization: 'Bearer valid.jwt.token' },
    };
    await expect(guard.canActivate(makeContext(req))).resolves.toBe(true);
    expect(req.user).toEqual({ id: USER_1, systemRole: 'USER' });

    // Suspended user denied
    identityClient.getCurrentUser.mockResolvedValueOnce({
      id: USER_1,
      systemRole: 'USER',
      status: 'SUSPENDED',
    });
    await expect(guard.canActivate(makeContext(req))).rejects.toThrow(AppException);

    // Identity outage fails closed with 503
    identityClient.getCurrentUser.mockRejectedValueOnce(
      new AppException(
        'IDENTITY_SERVICE_UNAVAILABLE',
        'Identity down',
        HttpStatus.SERVICE_UNAVAILABLE,
      ),
    );
    await expect(guard.canActivate(makeContext(req))).rejects.toThrow(AppException);
  });

  it('allows only active OWNER/MANAGER tenant members and rejects invalid tenantId or non-members', async () => {
    const identityClient = {
      getTenantContext: jest.fn<IdentityClientService['getTenantContext']>(async () => ({
        tenantId: TENANT_1,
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
      })),
    } as unknown as IdentityClientService & {
      getTenantContext: jest.MockedFunction<IdentityClientService['getTenantContext']>;
    };

    const guard = new TenantAccessGuard(identityClient);

    const req: Record<string, unknown> = {
      user: { id: USER_1, systemRole: 'USER' },
      params: { tenantId: TENANT_1 },
    };
    await expect(guard.canActivate(makeContext(req))).resolves.toBe(true);

    // Non-member rejected
    identityClient.getTenantContext.mockResolvedValueOnce({
      tenantId: TENANT_1,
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
    });
    await expect(guard.canActivate(makeContext(req))).rejects.toThrow(AppException);

    // Suspended tenant rejected
    identityClient.getTenantContext.mockResolvedValueOnce({
      tenantId: TENANT_1,
      tenantStatus: 'SUSPENDED',
      isMember: true,
      memberRole: 'OWNER',
      subscriptionStatus: null,
      startsAt: null,
      endsAt: null,
      planId: null,
      planName: null,
      maxActiveEvents: null,
      maxCampaignsPerMonth: null,
    });
    await expect(guard.canActivate(makeContext(req))).rejects.toThrow(AppException);

    // Invalid tenant UUID rejected with 400
    await expect(
      guard.canActivate(
        makeContext({
          user: { id: USER_1, systemRole: 'USER' },
          params: { tenantId: 'bad-id' },
        }),
      ),
    ).rejects.toThrow(AppException);
  });
});

describe('HealthController', () => {
  it('returns ok when notification_db is ready and 503 degraded when down', async () => {
    const prisma = {
      checkReadiness: jest.fn<PrismaService['checkReadiness']>(async () => true),
      getDatabaseName: jest.fn<PrismaService['getDatabaseName']>(async () => 'notification_db_test'),
      getDatabaseClusterId: jest.fn<PrismaService['getDatabaseClusterId']>(async () => 'cluster-1'),
    } as unknown as PrismaService & {
      checkReadiness: jest.MockedFunction<PrismaService['checkReadiness']>;
    };

    const controller = new HealthController(prisma);
    const statusSpy = jest.fn();
    const res = { status: statusSpy } as unknown as Response;

    const ok = await controller.check(res);
    expect(ok.status).toBe('ok');
    expect(ok.service).toBe('notification-service');
    expect(ok.database).toBe('up');
    expect(statusSpy).not.toHaveBeenCalled();

    prisma.checkReadiness.mockResolvedValueOnce(false);
    const degraded = await controller.check(res);
    expect(degraded.status).toBe('degraded');
    expect(degraded.database).toBe('down');
    expect(statusSpy).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
  });
});

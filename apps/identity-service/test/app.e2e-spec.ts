import { RequestMethod, ValidationPipe, type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PasswordService } from '../src/auth/password.service.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { INTERNAL_SERVICE_KEY_HEADER } from '../src/internal/guards/internal-service-key.guard.js';
import { SubscriptionsService } from '../src/subscriptions/subscriptions.service.js';
import { PlanStatus, SubscriptionStatus, SystemRole, TenantStatus, UserStatus } from '../generated/prisma/client.js';
import { resetIdentityDatabase } from './helpers/test-db.js';

const INTERNAL_KEY =
  process.env.INTERNAL_SERVICE_KEY ?? 'test-internal-service-key-min-32-characters-long';

describe('Identity & Tenant Service E2E (Real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let passwordService: PasswordService;
  let subscriptionsService: SubscriptionsService;

  let adminToken: string;
  let adminId: string;
  let activePlanId: string;
  let inactivePlanId: string;

  beforeAll(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET ?? 'test-jwt-secret-key-min-32-characters-long';
    process.env.INTERNAL_SERVICE_KEY = INTERNAL_KEY;
    process.env.AUTH_THROTTLE_LIMIT = '1000';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1', {
      exclude: [{ path: 'health', method: RequestMethod.GET }],
    });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    jwtService = app.get(JwtService);
    passwordService = app.get(PasswordService);
    subscriptionsService = app.get(SubscriptionsService);
  });

  beforeEach(async () => {
    await resetIdentityDatabase(prisma);

    const adminHash = await passwordService.hash('AdminPass!123456');
    const admin = await prisma.user.create({
      data: {
        fullName: 'Platform Admin',
        phone: '+989120000000',
        passwordHash: adminHash,
        systemRole: SystemRole.PLATFORM_ADMIN,
        status: UserStatus.ACTIVE,
      },
    });
    adminId = admin.id;

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ phone: '+989120000000', password: 'AdminPass!123456' })
      .expect(200);
    adminToken = loginRes.body.data.accessToken;

    const activePlanRes = await request(app.getHttpServer())
      .post('/api/v1/admin/plans')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Basic',
        price: 500000,
        maxActiveEvents: 5,
        maxCampaignsPerMonth: 10,
      })
      .expect(201);
    activePlanId = activePlanRes.body.data.id;

    const inactivePlanRes = await request(app.getHttpServer())
      .post('/api/v1/admin/plans')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Legacy',
        price: 100000,
        maxActiveEvents: 1,
        maxCampaignsPerMonth: 1,
        status: PlanStatus.INACTIVE,
      })
      .expect(201);
    inactivePlanId = inactivePlanRes.body.data.id;
  });

  afterAll(async () => {
    await app.close();
  });

  async function registerUser(fullName: string, phone: string, email?: string) {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ fullName, phone, ...(email ? { email } : {}), password: 'UserPass!123456' })
      .expect(201);
    return {
      user: res.body.data.user,
      token: res.body.data.accessToken as string,
    };
  }

  it('reports health check readiness without exposing credentials', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({
      status: 'ok',
      service: 'identity-service',
      database: 'up',
    });
  });

  it('covers authentication, privilege escalation defense, and immediate DB revocation', async () => {
    const alice = await registerUser('Alice', '09121111111', 'Alice@Example.com');
    expect(alice.user.email).toBe('alice@example.com');
    expect(alice.user.systemRole).toBe('USER');
    expect(alice.user.passwordHash).toBeUndefined();
    expect(alice.user.password_hash).toBeUndefined();

    // Duplicate phone & email rejected
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ fullName: 'DupPhone', phone: '+989121111111', password: 'UserPass!123456' })
      .expect(409);

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'DupEmail',
        phone: '+989122222222',
        email: 'alice@example.com',
        password: 'UserPass!123456',
      })
      .expect(409);

    // Reject self-assignment of PLATFORM_ADMIN via strict ValidationPipe
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Hacker',
        phone: '+989123333333',
        password: 'UserPass!123456',
        systemRole: 'PLATFORM_ADMIN',
      })
      .expect(400);

    // Wrong password rejected
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ phone: '+989121111111', password: 'WrongPassword!' })
      .expect(401);

    // Stale JWT claiming PLATFORM_ADMIN must still be denied because DB role is USER
    const forgedRoleToken = await jwtService.signAsync({
      sub: alice.user.id,
      systemRole: SystemRole.PLATFORM_ADMIN,
    });
    await request(app.getHttpServer())
      .get('/api/v1/admin/tenants')
      .set('Authorization', `Bearer ${forgedRoleToken}`)
      .expect(403);

    // Suspend user -> previously issued JWT immediately rejected
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${alice.user.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: UserStatus.SUSPENDED })
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ phone: '+989121111111', password: 'UserPass!123456' })
      .expect(403);

    // Admin cannot suspend self
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${adminId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: UserStatus.SUSPENDED })
      .expect(400);
  });

  it('covers tenant creation transaction, rollback, slugs, suspension, members, and cross-tenant isolation', async () => {
    const owner = await registerUser('Owner', '+989121000001');
    const manager = await registerUser('Manager', '+989121000002');
    const manager2 = await registerUser('Manager2', '+989121000003');
    const outsider = await registerUser('Outsider', '+989121000004');
    const suspendedUser = await registerUser('SuspendedUser', '+989121000005');

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${suspendedUser.user.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: UserStatus.SUSPENDED })
      .expect(200);

    // Creating tenant with inactive plan rolls back completely
    await request(app.getHttpServer())
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Fail Tenant', planId: inactivePlanId })
      .expect(400);
    expect(await prisma.tenant.count()).toBe(0);

    // Create tenant with Persian name (auto slug)
    const t1Res = await request(app.getHttpServer())
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'موسسه رویداد تهران', planId: activePlanId })
      .expect(201);
    const tenant1 = t1Res.body.data;

    // Duplicate explicit slug rejected
    await request(app.getHttpServer())
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Another', slug: tenant1.slug, planId: activePlanId })
      .expect(409);

    // Add first manager succeeds
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${tenant1.id}/manager`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: manager.user.id })
      .expect(201);

    // Second manager rejected
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${tenant1.id}/manager`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: manager2.user.id })
      .expect(409);

    // Duplicate member rejected
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${tenant1.id}/manager`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: manager.user.id })
      .expect(409);

    // Suspended user rejected as manager
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${tenant1.id}/manager`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: suspendedUser.user.id })
      .expect(400);

    // Manager cannot remove OWNER or manage manager or update tenant
    await request(app.getHttpServer())
      .delete(`/api/v1/tenants/${tenant1.id}/manager/${owner.user.id}`)
      .set('Authorization', `Bearer ${manager.token}`)
      .expect(403);

    // Even OWNER cannot remove self (OWNER)
    await request(app.getHttpServer())
      .delete(`/api/v1/tenants/${tenant1.id}/manager/${owner.user.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(403);

    // Outsider cannot access tenant1
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${tenant1.id}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    // Manager can belong to multiple tenants (create own tenant2)
    const t2Res = await request(app.getHttpServer())
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ name: 'Manager Own Tenant', planId: activePlanId })
      .expect(201);
    expect(t2Res.body.data.id).not.toBe(tenant1.id);

    const mineRes = await request(app.getHttpServer())
      .get('/api/v1/tenants/mine')
      .set('Authorization', `Bearer ${manager.token}`)
      .expect(200);
    expect(mineRes.body.data).toHaveLength(2);

    // Suspend tenant1 -> blocks OWNER and MANAGER, admin can still inspect
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/tenants/${tenant1.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: TenantStatus.SUSPENDED })
      .expect(200);

    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${tenant1.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${tenant1.id}`)
      .set('Authorization', `Bearer ${manager.token}`)
      .expect(403);

    const adminList = await request(app.getHttpServer())
      .get('/api/v1/admin/tenants')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminList.body.data.items.some((t: { id: string }) => t.id === tenant1.id)).toBe(true);
  });

  it('covers subscriptions renewal, expiration job, concurrent renewals, and internal API', async () => {
    const owner = await registerUser('SubOwner', '+989122000001');
    const outsider = await registerUser('SubOutsider', '+989122000002');
    const suspended = await registerUser('SubSuspended', '+989122000003');

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${suspended.user.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: UserStatus.SUSPENDED })
      .expect(200);

    const tenantRes = await request(app.getHttpServer())
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Sub Tenant', planId: activePlanId })
      .expect(201);
    const tenantId = tenantRes.body.data.id;

    // Price change on plan does not alter price_at_purchase
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/plans/${activePlanId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ price: 999000 })
      .expect(200);

    const overview = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${tenantId}/subscription`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(overview.body.data.current.priceAtPurchase).toBe('500000.00');

    // Renewal rejected while valid ACTIVE exists
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${tenantId}/subscriptions`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ planId: activePlanId })
      .expect(409);

    // Internal API rejects missing/invalid key
    await request(app.getHttpServer())
      .post(`/api/v1/internal/tenants/${tenantId}/context`)
      .send({ userId: owner.user.id })
      .expect(401);

    await request(app.getHttpServer())
      .post(`/api/v1/internal/tenants/${tenantId}/context`)
      .set(INTERNAL_SERVICE_KEY_HEADER, 'wrong-key')
      .send({ userId: owner.user.id })
      .expect(401);

    // Internal API returns valid member & plan limits
    const ctxRes = await request(app.getHttpServer())
      .post(`/api/v1/internal/tenants/${tenantId}/context`)
      .set(INTERNAL_SERVICE_KEY_HEADER, INTERNAL_KEY)
      .send({ userId: owner.user.id })
      .expect(200);
    expect(ctxRes.body.data.isMember).toBe(true);
    expect(ctxRes.body.data.memberRole).toBe('OWNER');
    expect(ctxRes.body.data.subscriptionStatus).toBe('ACTIVE');
    expect(ctxRes.body.data.maxActiveEvents).toBe(5);

    // Non-member and suspended user receive isMember: false with no plan details
    const nonMemberCtx = await request(app.getHttpServer())
      .post(`/api/v1/internal/tenants/${tenantId}/context`)
      .set(INTERNAL_SERVICE_KEY_HEADER, INTERNAL_KEY)
      .send({ userId: outsider.user.id })
      .expect(200);
    expect(nonMemberCtx.body.data.isMember).toBe(false);
    expect(nonMemberCtx.body.data.planId).toBeNull();

    const suspendedCtx = await request(app.getHttpServer())
      .post(`/api/v1/internal/tenants/${tenantId}/context`)
      .set(INTERNAL_SERVICE_KEY_HEADER, INTERNAL_KEY)
      .send({ userId: suspended.user.id })
      .expect(200);
    expect(suspendedCtx.body.data.isMember).toBe(false);

    // Force current subscription overdue WITHOUT running cron
    const pastEnd = new Date(Date.now() - 60_000);
    const pastStart = new Date(Date.now() - 2 * 86_400_000);
    await prisma.subscription.updateMany({
      where: { tenantId, status: SubscriptionStatus.ACTIVE },
      data: { startsAt: pastStart, endsAt: pastEnd },
    });

    // Effective status immediately reports EXPIRED
    const expiredOverview = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${tenantId}/subscription`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(expiredOverview.body.data.current).toBeNull();
    expect(expiredOverview.body.data.history[0].effectiveStatus).toBe('EXPIRED');

    const expiredInternal = await request(app.getHttpServer())
      .post(`/api/v1/internal/tenants/${tenantId}/context`)
      .set(INTERNAL_SERVICE_KEY_HEADER, INTERNAL_KEY)
      .send({ userId: owner.user.id })
      .expect(200);
    expect(expiredInternal.body.data.subscriptionStatus).toBe('EXPIRED');

    // Concurrent renewal requests -> exactly ONE succeeds (201) and other gets 409
    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/tenants/${tenantId}/subscriptions`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ planId: activePlanId }),
      request(app.getHttpServer())
        .post(`/api/v1/tenants/${tenantId}/subscriptions`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ planId: activePlanId }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const allSubs = await prisma.subscription.findMany({ where: { tenantId } });
    expect(allSubs).toHaveLength(2);
    expect(allSubs.filter((s) => s.status === SubscriptionStatus.ACTIVE)).toHaveLength(1);
    expect(allSubs.filter((s) => s.status === SubscriptionStatus.EXPIRED)).toHaveLength(1);

    // Idempotent expiration job returns 0 when nothing is overdue
    expect(await subscriptionsService.expireOverdueSubscriptions()).toBe(0);
  });
});

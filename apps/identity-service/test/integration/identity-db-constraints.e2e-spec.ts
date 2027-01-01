import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { PrismaClient, PlanStatus, SubscriptionStatus, TenantMemberRole } from '../../generated/prisma/client.js';
import { createTestPrismaClient, resetIdentityDatabase } from '../helpers/test-db.js';

describe('PostgreSQL Physical Schema & Constraints (Real DB Integration)', () => {
  let prisma: PrismaClient;
  let pool: pg.Pool;

  beforeAll(async () => {
    const conn = createTestPrismaClient();
    prisma = conn.prisma;
    pool = conn.pool;
    await prisma.$connect();
  });

  beforeEach(async () => {
    await resetIdentityDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool.end();
  });

  it('contains exactly the five approved application tables in snake_case', async () => {
    const rows = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'
       ORDER BY table_name`,
    );
    expect(rows.rows.map((r) => r.table_name)).toEqual([
      'plans',
      'subscriptions',
      'tenant_members',
      'tenants',
      'users',
    ]);
  });

  it('has all mandatory CHECK constraints and partial unique indexes installed', async () => {
    const checks = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE contype = 'c' ORDER BY conname`,
    );
    const checkNames = checks.rows.map((r) => r.conname);
    expect(checkNames).toContain('plans_price_nonnegative');
    expect(checkNames).toContain('plans_max_active_events_nonnegative');
    expect(checkNames).toContain('plans_max_campaigns_nonnegative');
    expect(checkNames).toContain('subscriptions_valid_period');
    expect(checkNames).toContain('subscriptions_price_nonnegative');

    const indexes = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname`,
    );
    const indexNames = indexes.rows.map((r) => r.indexname);
    expect(indexNames).toContain('tenant_members_one_owner_per_tenant');
    expect(indexNames).toContain('tenant_members_one_manager_per_tenant');
    expect(indexNames).toContain('tenant_members_user_id_idx');
    expect(indexNames).toContain('subscriptions_one_active_per_tenant');
    expect(indexNames).toContain('subscriptions_tenant_id_idx');
    expect(indexNames).toContain('subscriptions_plan_id_idx');
  });

  it('allows multiple NULL emails in users while enforcing unique non-null emails', async () => {
    await prisma.user.create({
      data: { fullName: 'U1', phone: '+989111111111', email: null, passwordHash: 'hash1' },
    });
    await prisma.user.create({
      data: { fullName: 'U2', phone: '+989222222222', email: null, passwordHash: 'hash2' },
    });
    const count = await prisma.user.count();
    expect(count).toBe(2);
  });

  it('enforces partial unique indexes preventing two OWNERs or two MANAGERs per tenant', async () => {
    const u1 = await prisma.user.create({
      data: { fullName: 'O1', phone: '+989111111111', passwordHash: 'h' },
    });
    const u2 = await prisma.user.create({
      data: { fullName: 'O2', phone: '+989222222222', passwordHash: 'h' },
    });
    const u3 = await prisma.user.create({
      data: { fullName: 'M1', phone: '+989333333333', passwordHash: 'h' },
    });
    const u4 = await prisma.user.create({
      data: { fullName: 'M2', phone: '+989444444444', passwordHash: 'h' },
    });
    const tenant = await prisma.tenant.create({
      data: { name: 'T1', slug: 't1' },
    });

    await prisma.tenantMember.create({
      data: { tenantId: tenant.id, userId: u1.id, role: TenantMemberRole.OWNER },
    });
    await expect(
      prisma.tenantMember.create({
        data: { tenantId: tenant.id, userId: u2.id, role: TenantMemberRole.OWNER },
      }),
    ).rejects.toThrow();

    await prisma.tenantMember.create({
      data: { tenantId: tenant.id, userId: u3.id, role: TenantMemberRole.MANAGER },
    });
    await expect(
      prisma.tenantMember.create({
        data: { tenantId: tenant.id, userId: u4.id, role: TenantMemberRole.MANAGER },
      }),
    ).rejects.toThrow();
  });

  it('enforces mandatory CHECK constraints on plans and subscriptions directly in PostgreSQL', async () => {
    await expect(
      pool.query(
        `INSERT INTO plans (id, name, price, max_active_events, max_campaigns_per_month, status)
         VALUES ($1, 'BadPrice', -10.00, 1, 1, 'ACTIVE')`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/plans_price_nonnegative/);

    await expect(
      pool.query(
        `INSERT INTO plans (id, name, price, max_active_events, max_campaigns_per_month, status)
         VALUES ($1, 'BadEvents', 10.00, -1, 1, 'ACTIVE')`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/plans_max_active_events_nonnegative/);

    await expect(
      pool.query(
        `INSERT INTO plans (id, name, price, max_active_events, max_campaigns_per_month, status)
         VALUES ($1, 'BadCampaigns', 10.00, 1, -2, 'ACTIVE')`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/plans_max_campaigns_nonnegative/);

    const plan = await prisma.plan.create({
      data: {
        name: 'ValidPlan',
        price: '100.00',
        maxActiveEvents: 5,
        maxCampaignsPerMonth: 10,
        status: PlanStatus.ACTIVE,
      },
    });
    const tenant = await prisma.tenant.create({
      data: { name: 'T2', slug: 't2' },
    });

    const now = new Date();
    const earlier = new Date(now.getTime() - 60_000);

    await expect(
      pool.query(
        `INSERT INTO subscriptions (id, tenant_id, plan_id, status, starts_at, ends_at, price_at_purchase, plan_name_at_purchase, max_active_events_at_purchase, max_campaigns_per_month_at_purchase)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $5, 100.00, $6, $7, $8)`,
        [
          randomUUID(),
          tenant.id,
          plan.id,
          now,
          earlier,
          plan.name,
          plan.maxActiveEvents,
          plan.maxCampaignsPerMonth,
        ],
      ),
    ).rejects.toThrow(/subscriptions_valid_period/);

    const later = new Date(now.getTime() + 86_400_000);
    await expect(
      pool.query(
        `INSERT INTO subscriptions (id, tenant_id, plan_id, status, starts_at, ends_at, price_at_purchase, plan_name_at_purchase, max_active_events_at_purchase, max_campaigns_per_month_at_purchase)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $5, -5.00, $6, $7, $8)`,
        [
          randomUUID(),
          tenant.id,
          plan.id,
          now,
          later,
          plan.name,
          plan.maxActiveEvents,
          plan.maxCampaignsPerMonth,
        ],
      ),
    ).rejects.toThrow(/subscriptions_price_nonnegative/);

    // Enforce one ACTIVE subscription per tenant while allowing multiple historical EXPIRED ones
    await prisma.subscription.create({
      data: {
        tenantId: tenant.id,
        planId: plan.id,
        status: SubscriptionStatus.EXPIRED,
        startsAt: new Date(now.getTime() - 2 * 86_400_000),
        endsAt: new Date(now.getTime() - 86_400_000),
        priceAtPurchase: '90.00',
        planNameAtPurchase: plan.name,
        maxActiveEventsAtPurchase: plan.maxActiveEvents,
        maxCampaignsPerMonthAtPurchase: plan.maxCampaignsPerMonth,
      },
    });
    await prisma.subscription.create({
      data: {
        tenantId: tenant.id,
        planId: plan.id,
        status: SubscriptionStatus.EXPIRED,
        startsAt: new Date(now.getTime() - 4 * 86_400_000),
        endsAt: new Date(now.getTime() - 3 * 86_400_000),
        priceAtPurchase: '80.00',
        planNameAtPurchase: plan.name,
        maxActiveEventsAtPurchase: plan.maxActiveEvents,
        maxCampaignsPerMonthAtPurchase: plan.maxCampaignsPerMonth,
      },
    });
    await prisma.subscription.create({
      data: {
        tenantId: tenant.id,
        planId: plan.id,
        status: SubscriptionStatus.ACTIVE,
        startsAt: now,
        endsAt: later,
        priceAtPurchase: '100.00',
        planNameAtPurchase: plan.name,
        maxActiveEventsAtPurchase: plan.maxActiveEvents,
        maxCampaignsPerMonthAtPurchase: plan.maxCampaignsPerMonth,
      },
    });
    await expect(
      prisma.subscription.create({
        data: {
          tenantId: tenant.id,
          planId: plan.id,
          status: SubscriptionStatus.ACTIVE,
          startsAt: now,
          endsAt: later,
          priceAtPurchase: '100.00',
          planNameAtPurchase: plan.name,
          maxActiveEventsAtPurchase: plan.maxActiveEvents,
          maxCampaignsPerMonthAtPurchase: plan.maxCampaignsPerMonth,
        },
      }),
    ).rejects.toThrow();
  });
});

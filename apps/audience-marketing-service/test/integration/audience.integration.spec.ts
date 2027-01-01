import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import type pg from 'pg';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { VerifiedTenantContext } from '../../src/auth/jwt.types.js';
import { CampaignsService } from '../../src/campaigns/campaigns.service.js';
import { CustomersService } from '../../src/customers/customers.service.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { SegmentsService } from '../../src/segments/segments.service.js';
import {
  createAudienceTestPrismaClient,
  resetAudienceDatabase,
} from '../helpers/test-db.js';

/**
 * Live PostgreSQL integration suite for Audience & Marketing Service.
 *
 * Requires a dedicated empty PostgreSQL database whose name ends with "_test"
 * configured via AUDIENCE_DATABASE_URL with Prisma migrations already deployed:
 *   npm run prisma:migrate:deploy:audience
 *   npm run test:integration:audience
 */
describe('Audience & Marketing Service — PostgreSQL integration', () => {
  let prisma: PrismaClient;
  let pool: pg.Pool;
  let customersService: CustomersService;
  let segmentsService: SegmentsService;
  let campaignsService: CampaignsService;

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const user1 = randomUUID();
  const user2 = randomUUID();
  const session1 = randomUUID();
  const event1 = randomUUID();

  function makeTenantContext(
    tenantId: string,
    maxCampaignsPerMonth = 5,
  ): VerifiedTenantContext {
    return {
      tenantId,
      tenantStatus: 'ACTIVE',
      isMember: true,
      memberRole: 'OWNER',
      subscriptionStatus: 'ACTIVE',
      startsAt: '2026-12-01T00:00:00Z',
      endsAt: '2027-01-01T00:00:00Z',
      planId: randomUUID(),
      planName: 'Pro',
      maxActiveEvents: 10,
      maxCampaignsPerMonth,
    };
  }

  beforeAll(async () => {
    const client = createAudienceTestPrismaClient();
    prisma = client.prisma;
    pool = client.pool;

    const prismaService = prisma as unknown as PrismaService;
    const noopIdentityClient = {
      batchLookupUsers: async () => new Map<string, string>(),
    };
    customersService = new CustomersService(prismaService, noopIdentityClient as never);
    segmentsService = new SegmentsService(prismaService);
    const noopOutbox = {
      publishPendingBatch: async () => ({ claimed: 0, published: 0, failed: 0 }),
    };
    campaignsService = new CampaignsService(
      prismaService,
      segmentsService,
      noopOutbox as never,
      noopIdentityClient as never,
    );
  });

  beforeEach(async () => {
    await resetAudienceDatabase(prisma);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  });

  it('contains exactly the six approved application tables and retains event_title on purchase_history', async () => {
    const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
        AND table_name <> '_prisma_migrations'
      ORDER BY table_name ASC
    `;

    expect(tables.map((t) => t.table_name)).toEqual([
      'audience_profiles',
      'campaign_recipients',
      'campaigns',
      'purchase_history',
      'segments',
      'waitlist_entries',
    ]);

    const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'purchase_history'
        AND column_name = 'event_title'
    `;
    expect(columns).toHaveLength(1);
  });

  it('deduplicates OrderPaid atomically, preserves event_title snapshot, and handles numeric(38,0) segment rules', async () => {
    const order1 = randomUUID();
    const first = await customersService.recordOrderPaid({
      tenantId: tenantA,
      orderId: order1,
      userId: user1,
      sessionId: session1,
      eventId: event1,
      eventTitle: 'Original Event Title',
      eventCategory: 'CONCERT',
      amount: '500000',
      paidAt: '2026-12-20T10:00:00Z',
    });
    expect(first.inserted).toBe(true);

    const dup = await customersService.recordOrderPaid({
      tenantId: tenantA,
      orderId: order1,
      userId: user1,
      sessionId: session1,
      eventId: event1,
      eventTitle: 'Renamed Event Title',
      eventCategory: 'CONCERT',
      amount: '500000',
      paidAt: '2026-12-21T10:00:00Z',
    });
    expect(dup.inserted).toBe(false);

    const purchases = await customersService.listCustomerPurchases(tenantA, user1, {
      page: 1,
      limit: 10,
    });
    expect(purchases.items).toHaveLength(1);
    expect(purchases.items[0].eventTitle).toBe('Original Event Title');

    const profile = await customersService.getCustomer(tenantA, user1);
    expect(profile.purchaseCount).toBe(1);
    expect(profile.totalSpent).toBe('500000');

    const maxThresholdSegment = await segmentsService.createSegment(tenantA, {
      name: 'Max Numeric Boundary',
      rules: { minTotalSpent: '9'.repeat(38) },
    });
    expect(maxThresholdSegment.rules.minTotalSpent).toBe('9'.repeat(38));

    const eligible = await prisma.$transaction((tx) =>
      segmentsService.hasEligibleProfilesTx(tx, tenantA, {
        minTotalSpent: '9'.repeat(38),
      }),
    );
    expect(eligible).toBe(false);
  });

  it('snapshots campaign recipients atomically via INSERT ... SELECT and enforces tenant isolation & delivery idempotency', async () => {
    await customersService.recordOrderPaid({
      tenantId: tenantA,
      orderId: randomUUID(),
      userId: user1,
      sessionId: session1,
      eventId: event1,
      eventTitle: 'Show A',
      eventCategory: 'THEATER',
      amount: '100000',
      paidAt: '2026-12-22T10:00:00Z',
    });
    await customersService.recordOrderPaid({
      tenantId: tenantB,
      orderId: randomUUID(),
      userId: user2,
      sessionId: session1,
      eventId: event1,
      eventTitle: 'Show B',
      eventCategory: 'THEATER',
      amount: '200000',
      paidAt: '2026-12-22T11:00:00Z',
    });

    const segment = await segmentsService.createSegment(tenantA, {
      name: 'Tenant A Theater',
      rules: { eventCategories: ['THEATER'] },
    });

    const campaign = await campaignsService.createCampaign(
      makeTenantContext(tenantA, 1),
      {
        segmentId: segment.id,
        title: 'VIP Invite',
        message: 'Doors open at 19:00',
        channel: 'IN_APP',
      },
      new Date('2026-12-28T12:00:00Z'),
    );

    expect(campaign.recipientCount).toBe(1);
    const recipients = await campaignsService.listCampaignRecipients(
      tenantA,
      campaign.id,
      { page: 1, limit: 10 },
    );
    expect(recipients.items).toHaveLength(1);
    expect(recipients.items[0].userId).toBe(user1);
    expect(recipients.items[0]).not.toHaveProperty('requestMessageId');
    const storedRecipient = await prisma.campaignRecipient.findFirstOrThrow({
      where: { campaignId: campaign.id, userId: user1 },
      select: { requestMessageId: true },
    });
    expect(storedRecipient.requestMessageId).toBeTruthy();

    await expect(
      campaignsService.createCampaign(
        makeTenantContext(tenantA, 1),
        {
          segmentId: segment.id,
          title: 'Second Campaign',
          message: 'Blocked by quota',
          channel: 'SMS_MOCK',
        },
        new Date('2026-12-28T12:05:00Z'),
      ),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_QUOTA_EXCEEDED' });

    const resultMessageId = randomUUID();
    const applied = await campaignsService.applyDeliveryResult({
      tenantId: tenantA,
      resultMessageId,
      campaignId: campaign.id,
      recipientUserId: user1,
      status: 'SUCCESS',
      attemptedAt: '2026-12-28T12:06:00Z',
    });
    expect(applied.kind).toBe('APPLIED');
    expect((await campaignsService.getCampaign(tenantA, campaign.id)).status).toBe(
      'COMPLETED',
    );
  });
});

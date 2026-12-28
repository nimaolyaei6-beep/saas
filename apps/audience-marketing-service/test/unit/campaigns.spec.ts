import { describe, expect, it, jest } from '@jest/globals';
import type { VerifiedTenantContext } from '../../src/auth/jwt.types.js';
import {
  CampaignsService,
  computeCampaignAggregateStatus,
} from '../../src/campaigns/campaigns.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const SEGMENT_1 = '22222222-2222-4222-8222-222222222222';
const CAMPAIGN_1 = '33333333-3333-4333-8333-333333333333';
const USER_1 = '44444444-4444-4444-8444-444444444444';
const USER_2 = '55555555-5555-4555-8555-555555555555';
const MSG_1 = '66666666-6666-4666-8666-666666666666';
const MSG_2 = '77777777-7777-4777-8777-777777777777';

function activeTenantContext(overrides: Partial<VerifiedTenantContext> = {}): VerifiedTenantContext {
  return {
    tenantId: TENANT_A,
    tenantStatus: 'ACTIVE',
    isMember: true,
    memberRole: 'OWNER',
    subscriptionStatus: 'ACTIVE',
    startsAt: '2026-12-01T00:00:00Z',
    endsAt: '2027-01-01T00:00:00Z',
    planId: '88888888-8888-4888-8888-888888888888',
    planName: 'Pro',
    maxActiveEvents: 10,
    maxCampaignsPerMonth: 2,
    ...overrides,
  };
}

describe('CampaignsService', () => {
  it('computes campaign aggregate status strictly from recipient final states', () => {
    expect(computeCampaignAggregateStatus(['PENDING', 'SUCCESS'])).toBe('PROCESSING');
    expect(computeCampaignAggregateStatus(['SUCCESS', 'SUCCESS'])).toBe('COMPLETED');
    expect(computeCampaignAggregateStatus(['SUCCESS', 'FAILED'])).toBe(
      'COMPLETED_WITH_ERRORS',
    );
    expect(computeCampaignAggregateStatus(['FAILED'])).toBe('COMPLETED_WITH_ERRORS');
  });

  it('requires active subscription and treats maxCampaignsPerMonth=0 as zero allowed', async () => {
    const prisma = { $transaction: jest.fn() };
    const segments = { evaluateEligibleUserIdsTx: jest.fn() };
    const outbox = { publishPendingBatch: jest.fn(async () => ({ claimed: 0, published: 0, failed: 0 })) };
    const service = new CampaignsService(prisma as never, segments as never, outbox as never);

    await expect(
      service.createCampaign(
        activeTenantContext({ subscriptionStatus: 'EXPIRED' }),
        {
          segmentId: SEGMENT_1,
          title: 'Promo',
          message: 'Hello',
          channel: 'IN_APP',
        },
      ),
    ).rejects.toMatchObject({ code: 'SUBSCRIPTION_INACTIVE' });

    const tx = {
      $queryRaw: jest.fn(async () => [{ locked: '' }]),
      segment: { findFirst: jest.fn(async () => ({ id: SEGMENT_1, rulesJson: {} })) },
      campaign: { count: jest.fn(async () => 0), create: jest.fn() },
      campaignRecipient: { createMany: jest.fn() },
    };
    const zeroQuotaPrisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const zeroSegments = { evaluateEligibleUserIdsTx: jest.fn(async () => [USER_1]) };
    const zeroService = new CampaignsService(
      zeroQuotaPrisma as never,
      zeroSegments as never,
      outbox as never,
    );

    await expect(
      zeroService.createCampaign(
        activeTenantContext({ maxCampaignsPerMonth: 0 }),
        {
          segmentId: SEGMENT_1,
          title: 'Promo',
          message: 'Hello',
          channel: 'IN_APP',
        },
      ),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_QUOTA_EXCEEDED' });

    expect(tx.campaign.create).not.toHaveBeenCalled();
  });

  it('rejects empty-recipient campaigns without creating campaign or consuming quota', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => [{ locked: '' }]),
      segment: { findFirst: jest.fn(async () => ({ id: SEGMENT_1, rulesJson: {} })) },
      campaign: { count: jest.fn(async () => 0), create: jest.fn() },
      campaignRecipient: { createMany: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const segments = { evaluateEligibleUserIdsTx: jest.fn(async () => []) };
    const outbox = { publishPendingBatch: jest.fn(async () => ({ claimed: 0, published: 0, failed: 0 })) };
    const service = new CampaignsService(prisma as never, segments as never, outbox as never);

    await expect(
      service.createCampaign(activeTenantContext(), {
        segmentId: SEGMENT_1,
        title: 'Promo',
        message: 'Hello',
        channel: 'SMS_MOCK',
      }),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_NO_RECIPIENTS' });

    expect(tx.campaign.create).not.toHaveBeenCalled();
    expect(outbox.publishPendingBatch).not.toHaveBeenCalled();
  });

  it('creates campaign and recipient snapshot atomically and nudges outbox ONLY after commit', async () => {
    const events: string[] = [];
    const tx = {
      $queryRaw: jest.fn(async () => {
        events.push('lock');
        return [{ locked: '' }];
      }),
      segment: { findFirst: jest.fn(async () => ({ id: SEGMENT_1, rulesJson: {} })) },
      campaign: {
        count: jest.fn(async () => 1),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          events.push('create_campaign');
          return {
            ...data,
            createdAt: new Date('2026-12-28T12:00:00Z'),
          };
        }),
      },
      campaignRecipient: {
        createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          events.push(`create_recipients:${data.length}`);
          expect(data[0].requestMessageId).toBeTruthy();
          expect(data[1].requestMessageId).toBeTruthy();
          expect(data[0].requestMessageId).not.toBe(data[1].requestMessageId);
          return { count: data.length };
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
        const result = await fn(tx);
        events.push('commit');
        return result;
      }),
    };
    const segments = { evaluateEligibleUserIdsTx: jest.fn(async () => [USER_1, USER_2]) };
    const outbox = {
      publishPendingBatch: jest.fn(async () => {
        events.push('outbox_nudge');
        return { claimed: 0, published: 0, failed: 0 };
      }),
    };
    const service = new CampaignsService(prisma as never, segments as never, outbox as never);

    const created = await service.createCampaign(
      activeTenantContext({ maxCampaignsPerMonth: 2 }),
      {
        segmentId: SEGMENT_1,
        title: 'Launch',
        message: 'Welcome!',
        channel: 'SMS_MOCK',
      },
      new Date('2026-12-28T12:00:00Z'),
    );

    expect(created.status).toBe('PROCESSING');
    expect(created.recipientCount).toBe(2);
    expect(events).toEqual([
      'lock',
      'create_campaign',
      'create_recipients:2',
      'commit',
      'outbox_nudge',
    ]);
  });

  it('rejects tenant mismatch, deduplicates repeated resultMessageId, and never overwrites final status', async () => {
    const campaignState = { id: CAMPAIGN_1, tenantId: TENANT_A, status: 'PROCESSING' as const };
    const recipients = new Map([
      [USER_1, { status: 'PENDING', resultMessageId: null as string | null }],
    ]);

    const tx = {
      $queryRaw: jest.fn(async () => [{ locked: '' }]),
      campaign: {
        findUnique: jest.fn(async () => ({ ...campaignState })),
        update: jest.fn(async ({ data }: { data: { status: string } }) => {
          campaignState.status = data.status as never;
        }),
      },
      campaignRecipient: {
        findUnique: jest.fn(
          async ({
            where,
          }: {
            where: {
              resultMessageId?: string;
              campaignId_userId?: { campaignId: string; userId: string };
            };
          }) => {
            if (where.resultMessageId) {
              for (const [userId, r] of recipients.entries()) {
                if (r.resultMessageId === where.resultMessageId) {
                  return { campaignId: CAMPAIGN_1, userId };
                }
              }
              return null;
            }
            const uid = where.campaignId_userId?.userId;
            return uid ? recipients.get(uid) ?? null : null;
          },
        ),
        update: jest.fn(
          async ({
            where,
            data,
          }: {
            where: { campaignId_userId: { userId: string } };
            data: { status: string; resultMessageId: string };
          }) => {
            recipients.set(where.campaignId_userId.userId, {
              status: data.status,
              resultMessageId: data.resultMessageId,
            });
          },
        ),
        findMany: jest.fn(async () => [...recipients.values()]),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const service = new CampaignsService(prisma as never, {} as never, {} as never);

    const wrongTenant = await service.applyDeliveryResult({
      tenantId: '99999999-9999-4999-8999-999999999999',
      resultMessageId: MSG_1,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'SUCCESS',
      attemptedAt: '2026-12-28T12:00:00Z',
    });
    expect(wrongTenant).toEqual({
      kind: 'REJECTED',
      reason: 'Tenant mismatch for campaign',
    });

    const applied = await service.applyDeliveryResult({
      tenantId: TENANT_A,
      resultMessageId: MSG_1,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'SUCCESS',
      attemptedAt: '2026-12-28T12:00:00Z',
    });
    expect(applied.kind).toBe('APPLIED');
    expect(campaignState.status).toBe('COMPLETED');

    const dup = await service.applyDeliveryResult({
      tenantId: TENANT_A,
      resultMessageId: MSG_1,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'SUCCESS',
      attemptedAt: '2026-12-28T12:00:00Z',
    });
    expect(dup.kind).toBe('DUPLICATE_MESSAGE');

    const conflicting = await service.applyDeliveryResult({
      tenantId: TENANT_A,
      resultMessageId: MSG_2,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'FAILED',
      attemptedAt: '2026-12-28T12:05:00Z',
    });
    expect(conflicting.kind).toBe('ALREADY_FINALIZED');
    expect(recipients.get(USER_1)?.status).toBe('SUCCESS');
    expect(campaignState.status).toBe('COMPLETED');
  });
});

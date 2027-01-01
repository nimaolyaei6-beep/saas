import 'reflect-metadata';
import { describe, expect, it, jest } from '@jest/globals';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { VerifiedTenantContext } from '../../src/auth/jwt.types.js';
import {
  CampaignsService,
  computeCampaignAggregateStatus,
} from '../../src/campaigns/campaigns.service.js';
import { CreateCampaignDto } from '../../src/campaigns/dto/campaign.dto.js';
import { getTehranMonthBounds } from '../../src/common/utils/money.util.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const SEGMENT_1 = '22222222-2222-4222-8222-222222222222';
const CAMPAIGN_1 = '33333333-3333-4333-8333-333333333333';
const USER_1 = '44444444-4444-4444-8444-444444444444';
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

function makeIdentityClient() {
  return {
    batchLookupUsers: jest.fn(async () => new Map<string, string>()),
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

  it('rejects empty or whitespace-only campaign title and message in DTO validation', async () => {
    const whitespaceTitle = plainToInstance(CreateCampaignDto, {
      segmentId: SEGMENT_1,
      title: '   \t\n  ',
      message: 'Valid message',
      channel: 'IN_APP',
    });
    const titleErrors = await validate(whitespaceTitle);
    expect(titleErrors.some((e) => e.property === 'title')).toBe(true);

    const whitespaceMessage = plainToInstance(CreateCampaignDto, {
      segmentId: SEGMENT_1,
      title: 'Valid title',
      message: '   ',
      channel: 'SMS_MOCK',
    });
    const messageErrors = await validate(whitespaceMessage);
    expect(messageErrors.some((e) => e.property === 'message')).toBe(true);

    const paddedValid = plainToInstance(CreateCampaignDto, {
      segmentId: SEGMENT_1,
      title: '  Early Bird  ',
      message: '  Starts soon!  ',
      channel: 'IN_APP',
    });
    expect(await validate(paddedValid)).toHaveLength(0);
    expect(paddedValid.title).toBe('Early Bird');
    expect(paddedValid.message).toBe('Starts soon!');
  });

  it('rejects whitespace-only campaign title or message defensively at service layer', async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new CampaignsService(
      prisma as never,
      {} as never,
      {} as never,
      makeIdentityClient() as never,
    );

    await expect(
      service.createCampaign(activeTenantContext(), {
        segmentId: SEGMENT_1,
        title: '   ',
        message: 'Hello',
        channel: 'IN_APP',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      service.createCampaign(activeTenantContext(), {
        segmentId: SEGMENT_1,
        title: 'Promo',
        message: '\n\t ',
        channel: 'IN_APP',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('requires active subscription and treats maxCampaignsPerMonth=0 as zero allowed', async () => {
    const prisma = { $transaction: jest.fn() };
    const segments = {
      hasEligibleProfilesTx: jest.fn(),
      snapshotCampaignRecipientsTx: jest.fn(),
    };
    const outbox = { publishPendingBatch: jest.fn(async () => ({ claimed: 0, published: 0, failed: 0 })) };
    const service = new CampaignsService(
      prisma as never,
      segments as never,
      outbox as never,
      makeIdentityClient() as never,
    );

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
      segment: { findFirst: jest.fn(async () => ({ id: SEGMENT_1, name: 'VIP', rulesJson: {} })) },
      campaign: { count: jest.fn(async () => 0), create: jest.fn() },
    };
    const zeroQuotaPrisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const zeroSegments = {
      hasEligibleProfilesTx: jest.fn(async () => true),
      snapshotCampaignRecipientsTx: jest.fn(),
    };
    const zeroService = new CampaignsService(
      zeroQuotaPrisma as never,
      zeroSegments as never,
      outbox as never,
      makeIdentityClient() as never,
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
    expect(zeroSegments.snapshotCampaignRecipientsTx).not.toHaveBeenCalled();
  });

  it('rejects empty-recipient campaigns without creating campaign or consuming quota', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => [{ locked: '' }]),
      segment: { findFirst: jest.fn(async () => ({ id: SEGMENT_1, name: 'VIP', rulesJson: {} })) },
      campaign: { count: jest.fn(async () => 0), create: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const segments = {
      hasEligibleProfilesTx: jest.fn(async () => false),
      snapshotCampaignRecipientsTx: jest.fn(),
    };
    const outbox = { publishPendingBatch: jest.fn(async () => ({ claimed: 0, published: 0, failed: 0 })) };
    const service = new CampaignsService(
      prisma as never,
      segments as never,
      outbox as never,
      makeIdentityClient() as never,
    );

    await expect(
      service.createCampaign(activeTenantContext(), {
        segmentId: SEGMENT_1,
        title: 'Promo',
        message: 'Hello',
        channel: 'SMS_MOCK',
      }),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_NO_RECIPIENTS' });

    expect(tx.campaign.create).not.toHaveBeenCalled();
    expect(segments.snapshotCampaignRecipientsTx).not.toHaveBeenCalled();
    expect(outbox.publishPendingBatch).not.toHaveBeenCalled();
  });

  it('creates campaign and snapshots recipients atomically inside PostgreSQL, nudging outbox ONLY after commit', async () => {
    const events: string[] = [];
    const tx = {
      $queryRaw: jest.fn(async () => {
        events.push('lock');
        return [{ locked: '' }];
      }),
      segment: { findFirst: jest.fn(async () => ({ id: SEGMENT_1, name: 'VIP', rulesJson: {} })) },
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
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
        const result = await fn(tx);
        events.push('commit');
        return result;
      }),
    };
    const segments = {
      hasEligibleProfilesTx: jest.fn(async () => {
        events.push('check_eligible');
        return true;
      }),
      snapshotCampaignRecipientsTx: jest.fn(async () => {
        events.push('snapshot_recipients:2500');
        return 2500;
      }),
    };
    const outbox = {
      publishPendingBatch: jest.fn(async () => {
        events.push('outbox_nudge');
        return { claimed: 0, published: 0, failed: 0 };
      }),
    };
    const service = new CampaignsService(
      prisma as never,
      segments as never,
      outbox as never,
      makeIdentityClient() as never,
    );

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
    expect(created.recipientCount).toBe(2500);
    expect(events).toEqual([
      'lock',
      'check_eligible',
      'create_campaign',
      'snapshot_recipients:2500',
      'commit',
      'outbox_nudge',
    ]);
  });

  it('aborts transaction and skips outbox nudge if snapshot inserts zero recipients', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => [{ locked: '' }]),
      segment: { findFirst: jest.fn(async () => ({ id: SEGMENT_1, name: 'VIP', rulesJson: {} })) },
      campaign: {
        count: jest.fn(async () => 0),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...data,
          createdAt: new Date('2026-12-28T12:00:00Z'),
        })),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const segments = {
      hasEligibleProfilesTx: jest.fn(async () => true),
      snapshotCampaignRecipientsTx: jest.fn(async () => 0),
    };
    const outbox = { publishPendingBatch: jest.fn() };
    const service = new CampaignsService(
      prisma as never,
      segments as never,
      outbox as never,
      makeIdentityClient() as never,
    );

    await expect(
      service.createCampaign(activeTenantContext(), {
        segmentId: SEGMENT_1,
        title: 'Launch',
        message: 'Welcome!',
        channel: 'IN_APP',
      }),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_NO_RECIPIENTS' });
    expect(outbox.publishPendingBatch).not.toHaveBeenCalled();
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
    const service = new CampaignsService(
      prisma as never,
      {} as never,
      {} as never,
      makeIdentityClient() as never,
    );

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

  it('computes monthly campaign quota bounds in Asia/Tehran', () => {
    // 2026-12-31T21:00:00Z is 2027-01-01T00:30:00+03:30 in Asia/Tehran
    const bounds = getTehranMonthBounds(new Date('2026-12-31T21:00:00Z'));
    expect(bounds.monthKey).toBe('2027-01');
    expect(bounds.monthStart.toISOString()).toBe('2026-12-31T20:30:00.000Z');
    expect(bounds.nextMonthStart.toISOString()).toBe('2027-01-31T20:30:00.000Z');
  });

  it('sanitizes and persists failureReason on FAILED delivery results and clears it on SUCCESS', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const makeTx = (status: 'PENDING') => ({
      $queryRaw: jest.fn(async () => [{ locked: '' }]),
      campaign: {
        findUnique: jest.fn(async () => ({
          id: CAMPAIGN_1,
          tenantId: TENANT_A,
          status: 'PROCESSING',
        })),
        update: jest.fn(async () => undefined),
      },
      campaignRecipient: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null as never)
          .mockResolvedValueOnce({ status, resultMessageId: null } as never),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          updates.push(data);
        }),
        findMany: jest.fn(async () => [{ status: 'FAILED' }]),
      },
    });

    const failedTx = makeTx('PENDING');
    const failedService = new CampaignsService(
      { $transaction: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(failedTx)) } as never,
      {} as never,
      {} as never,
      makeIdentityClient() as never,
    );
    const overlongSecret = `  Bearer secret-token-123 ${'x'.repeat(1100)}  `;
    await failedService.applyDeliveryResult({
      tenantId: TENANT_A,
      resultMessageId: MSG_1,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'FAILED',
      attemptedAt: '2026-12-28T12:00:00Z',
      errorMessage: overlongSecret,
    });
    expect(typeof updates[0].failureReason).toBe('string');
    expect((updates[0].failureReason as string).length).toBeLessThanOrEqual(1000);
    expect(updates[0].failureReason as string).not.toContain('secret-token-123');

    const successTx = makeTx('PENDING');
    const successService = new CampaignsService(
      { $transaction: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(successTx)) } as never,
      {} as never,
      {} as never,
      makeIdentityClient() as never,
    );
    await successService.applyDeliveryResult({
      tenantId: TENANT_A,
      resultMessageId: MSG_2,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'SUCCESS',
      attemptedAt: '2026-12-28T12:05:00Z',
      errorMessage: 'should be ignored on success',
    });
    expect(updates[1].failureReason).toBeNull();
  });

  it('returns only organizer-facing recipient fields without outbox or message ID diagnostics', async () => {
    const findMany = jest.fn(async (_args: unknown) => [
      { userId: USER_1, status: 'FAILED', failureReason: 'SMS gateway rejected number' },
      { userId: '55555555-5555-4555-8555-555555555555', status: 'SUCCESS', failureReason: 'stale' },
      { userId: '66666666-6666-4666-8666-666666666666', status: 'PENDING', failureReason: null },
    ]);
    const prisma = {
      campaign: { findFirst: jest.fn(async () => ({ id: CAMPAIGN_1 })) },
      $transaction: jest.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
      campaignRecipient: {
        findMany,
        count: jest.fn(async () => 3),
      },
    };
    const identity = {
      batchLookupUsers: jest.fn(async () => new Map([[USER_1, 'Ali Rezaei']])),
    };

    const result = await new CampaignsService(
      prisma as never,
      {} as never,
      {} as never,
      identity as never,
    ).listCampaignRecipients(TENANT_A, CAMPAIGN_1, { page: 1, limit: 20 });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { userId: true, status: true, failureReason: true },
      }),
    );
    expect(result.items).toEqual([
      {
        userId: USER_1,
        fullName: 'Ali Rezaei',
        status: 'FAILED',
        failureReason: 'SMS gateway rejected number',
      },
      {
        userId: '55555555-5555-4555-8555-555555555555',
        fullName: null,
        status: 'SUCCESS',
        failureReason: null,
      },
      {
        userId: '66666666-6666-4666-8666-666666666666',
        fullName: null,
        status: 'PENDING',
        failureReason: null,
      },
    ]);
    for (const item of result.items) {
      expect(Object.keys(item).sort()).toEqual([
        'failureReason',
        'fullName',
        'status',
        'userId',
      ]);
    }
  });
});

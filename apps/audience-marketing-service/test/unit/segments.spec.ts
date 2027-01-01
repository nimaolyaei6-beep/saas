import 'reflect-metadata';
import { describe, expect, it, jest } from '@jest/globals';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateSegmentDto, UpdateSegmentDto } from '../../src/segments/dto/segment.dto.js';
import {
  MAX_PG_NUMERIC_38_0,
  doesProfileMatchSegmentRules,
  parseSegmentRules,
} from '../../src/segments/segment-rules.js';
import { SegmentsService } from '../../src/segments/segments.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const SEGMENT_1 = '22222222-2222-4222-8222-222222222222';
const CAMPAIGN_1 = '33333333-3333-4333-8333-333333333333';

describe('Segment rules validation and evaluation', () => {
  it('accepts empty {} rules matching all profiles with an AudienceProfile', () => {
    const parsed = parseSegmentRules({});
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(
        doesProfileMatchSegmentRules(parsed.data, {
          purchaseCount: 1,
          totalSpent: '0',
          purchasedCategories: ['OTHER'],
        }),
      ).toBe(true);
    }
  });

  it('combines criteria with AND and eventCategories with OR against total profile stats', () => {
    const parsed = parseSegmentRules({
      eventCategories: ['THEATER', 'CONCERT', 'THEATER'],
      minPurchaseCount: 3,
      minTotalSpent: '1000000',
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data.eventCategories).toEqual(['THEATER', 'CONCERT']);

    // Customer has 1 CONCERT + 2 COMEDY = 3 total purchases, total spent 1,000,000 -> MATCH
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 3,
        totalSpent: '1000000',
        purchasedCategories: ['CONCERT', 'COMEDY'],
      }),
    ).toBe(true);

    // Fails minPurchaseCount
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 2,
        totalSpent: '5000000',
        purchasedCategories: ['THEATER'],
      }),
    ).toBe(false);

    // Fails minTotalSpent
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 10,
        totalSpent: '999999',
        purchasedCategories: ['THEATER'],
      }),
    ).toBe(false);

    // Fails eventCategories
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 10,
        totalSpent: '5000000',
        purchasedCategories: ['COMEDY', 'FESTIVAL'],
      }),
    ).toBe(false);
  });

  it('enforces PostgreSQL numeric(38,0) precision boundaries for minTotalSpent without truncation', () => {
    const maxStr = '9'.repeat(38);
    expect(MAX_PG_NUMERIC_38_0.toString(10)).toBe(maxStr);

    const zero = parseSegmentRules({ minTotalSpent: '0' });
    expect(zero.success).toBe(true);
    if (zero.success) {
      expect(zero.data.minTotalSpent).toBe('0');
    }

    const maxValid = parseSegmentRules({ minTotalSpent: maxStr });
    expect(maxValid.success).toBe(true);
    if (maxValid.success) {
      expect(maxValid.data.minTotalSpent).toBe(maxStr);
    }

    const leadingZerosMaxValid = parseSegmentRules({ minTotalSpent: `00000${maxStr}` });
    expect(leadingZerosMaxValid.success).toBe(true);
    if (leadingZerosMaxValid.success) {
      expect(leadingZerosMaxValid.data.minTotalSpent).toBe(maxStr);
    }

    // 10^38 overflows numeric(38, 0)
    expect(parseSegmentRules({ minTotalSpent: `1${'0'.repeat(38)}` }).success).toBe(false);
    expect(parseSegmentRules({ minTotalSpent: '9'.repeat(39) }).success).toBe(false);
    expect(parseSegmentRules({ minTotalSpent: '-1' }).success).toBe(false);
    expect(parseSegmentRules({ minTotalSpent: ' 100' }).success).toBe(false);
    expect(parseSegmentRules({ minTotalSpent: '100 ' }).success).toBe(false);
    expect(parseSegmentRules({ minTotalSpent: '' }).success).toBe(false);
  });

  it('rejects unknown keys, invalid categories, floats, and empty category arrays', () => {
    expect(parseSegmentRules({ unknownKey: true }).success).toBe(false);
    expect(parseSegmentRules({ eventCategories: [] }).success).toBe(false);
    expect(parseSegmentRules({ eventCategories: ['OPERA'] }).success).toBe(false);
    expect(parseSegmentRules({ minPurchaseCount: 0 }).success).toBe(false);
    expect(parseSegmentRules({ minPurchaseCount: 1.5 }).success).toBe(false);
    expect(parseSegmentRules({ minTotalSpent: '100.5' }).success).toBe(false);
    expect(parseSegmentRules({ minTotalSpent: 1000 }).success).toBe(false);
    expect(parseSegmentRules([]).success).toBe(false);
  });

  it('rejects empty or whitespace-only segment names in create and update DTOs', async () => {
    const createWhitespace = plainToInstance(CreateSegmentDto, {
      name: '   \t  ',
      rules: {},
    });
    expect((await validate(createWhitespace)).some((e) => e.property === 'name')).toBe(true);

    const createValid = plainToInstance(CreateSegmentDto, {
      name: '  VIP Buyers  ',
      rules: {},
    });
    expect(await validate(createValid)).toHaveLength(0);
    expect(createValid.name).toBe('VIP Buyers');

    const updateWhitespace = plainToInstance(UpdateSegmentDto, {
      name: '   ',
    });
    expect((await validate(updateWhitespace)).some((e) => e.property === 'name')).toBe(true);

    const updateOmitted = plainToInstance(UpdateSegmentDto, {
      rules: {},
    });
    expect(await validate(updateOmitted)).toHaveLength(0);
  });

  it('rejects whitespace-only segment names defensively at service layer', async () => {
    const prisma = {
      segment: {
        create: jest.fn(),
        findFirst: jest.fn(async () => ({ id: SEGMENT_1 })),
        update: jest.fn(),
      },
    };
    const service = new SegmentsService(prisma as never);

    await expect(
      service.createSegment(TENANT_A, { name: '   ', rules: {} }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(prisma.segment.create).not.toHaveBeenCalled();

    await expect(
      service.updateSegment(TENANT_A, SEGMENT_1, { name: '\t\n ' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(prisma.segment.update).not.toHaveBeenCalled();
  });

  it('checks eligibility with LIMIT 1 and snapshots recipients with database-side INSERT ... SELECT', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => [{ exists_flag: 1 }]),
      $executeRaw: jest.fn(async () => 42),
    };
    const service = new SegmentsService({} as never);

    expect(await service.hasEligibleProfilesTx(tx as never, TENANT_A, {})).toBe(true);
    const selectSql = (tx.$queryRaw.mock.calls[0] as unknown as [{ sql: string }])[0].sql;
    expect(selectSql).toContain('LIMIT 1');
    expect(selectSql).toContain('ap."tenant_id"');

    const count = await service.snapshotCampaignRecipientsTx(
      tx as never,
      CAMPAIGN_1,
      TENANT_A,
      { minTotalSpent: '1000' },
      new Date('2026-12-28T12:00:00Z'),
    );
    expect(count).toBe(42);
    const insertSql = (tx.$executeRaw.mock.calls[0] as unknown as [{ sql: string }])[0].sql;
    expect(insertSql).toContain('INSERT INTO "campaign_recipients"');
    expect(insertSql).toContain('gen_random_uuid()');
    expect(insertSql).toContain('::numeric(38, 0)');
  });

  it('refuses deletion of a segment referenced by existing campaigns', async () => {
    const prisma = {
      segment: {
        findFirst: jest.fn(async () => ({ id: SEGMENT_1 })),
        delete: jest.fn(async () => undefined),
      },
      campaign: {
        count: jest.fn(async () => 2),
      },
    };
    const service = new SegmentsService(prisma as never);

    await expect(service.deleteSegment(TENANT_A, SEGMENT_1)).rejects.toMatchObject({
      code: 'SEGMENT_IN_USE',
    });
    expect(prisma.segment.delete).not.toHaveBeenCalled();
  });

  it('rejects updating a segment owned by another tenant', async () => {
    const prisma = {
      segment: {
        findFirst: jest.fn(async () => null),
        update: jest.fn(async () => undefined),
      },
    };
    const service = new SegmentsService(prisma as never);

    await expect(
      service.updateSegment(TENANT_A, SEGMENT_1, { name: 'Hacked' }),
    ).rejects.toMatchObject({
      code: 'SEGMENT_NOT_FOUND',
    });
    expect(prisma.segment.update).not.toHaveBeenCalled();
  });

  it('validates city rule trimming, scopes count/spend to city, and keeps eventCategories global across all cities', () => {
    expect(parseSegmentRules({ city: '   ' }).success).toBe(false);
    const parsed = parseSegmentRules({
      city: '  Tehran  ',
      minPurchaseCount: 2,
      minTotalSpent: '5000',
      eventCategories: ['CONCERT'],
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.city).toBe('Tehran');

    // Matches when Tehran purchases satisfy count/spend and CONCERT was bought in Tehran
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 3,
        totalSpent: '10000',
        purchasedCategories: ['CONCERT', 'THEATER'],
        purchases: [
          { city: 'Tehran', eventCategory: 'CONCERT', amount: '3000' },
          { city: 'Tehran', eventCategory: 'THEATER', amount: '2500' },
          { city: 'Shiraz', eventCategory: 'COMEDY', amount: '4500' },
        ],
      }),
    ).toBe(true);

    // Matches when Tehran satisfies count/spend AND CONCERT was bought globally in Shiraz
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 3,
        totalSpent: '10000',
        purchasedCategories: ['CONCERT', 'THEATER'],
        purchases: [
          { city: 'Tehran', eventCategory: 'THEATER', amount: '3000' },
          { city: 'Tehran', eventCategory: 'THEATER', amount: '2500' },
          { city: 'Shiraz', eventCategory: 'CONCERT', amount: '4500' },
        ],
      }),
    ).toBe(true);

    // Fails when Tehran spend is below minTotalSpent even though global spend + CONCERT satisfy criteria
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 3,
        totalSpent: '10000',
        purchasedCategories: ['CONCERT', 'THEATER'],
        purchases: [
          { city: 'Tehran', eventCategory: 'THEATER', amount: '1000' },
          { city: 'Tehran', eventCategory: 'THEATER', amount: '1000' },
          { city: 'Shiraz', eventCategory: 'CONCERT', amount: '8000' },
        ],
      }),
    ).toBe(false);

    // Fails when Tehran purchase count is below minPurchaseCount
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 3,
        totalSpent: '10000',
        purchasedCategories: ['CONCERT', 'THEATER'],
        purchases: [
          { city: 'Tehran', eventCategory: 'THEATER', amount: '6000' },
          { city: 'Shiraz', eventCategory: 'CONCERT', amount: '2000' },
          { city: 'Shiraz', eventCategory: 'COMEDY', amount: '2000' },
        ],
      }),
    ).toBe(false);

    // Fails when customer has zero purchases in Tehran
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 2,
        totalSpent: '10000',
        purchasedCategories: ['CONCERT'],
        purchases: [
          { city: 'Shiraz', eventCategory: 'CONCERT', amount: '5000' },
          { city: 'Shiraz', eventCategory: 'CONCERT', amount: '5000' },
        ],
      }),
    ).toBe(false);

    // Fails when customer has Tehran count/spend but no CONCERT purchase in any city
    expect(
      doesProfileMatchSegmentRules(parsed.data, {
        purchaseCount: 2,
        totalSpent: '10000',
        purchasedCategories: ['THEATER'],
        purchases: [
          { city: 'Tehran', eventCategory: 'THEATER', amount: '5000' },
          { city: 'Tehran', eventCategory: 'THEATER', amount: '5000' },
        ],
      }),
    ).toBe(false);

    const service = new SegmentsService({} as never);
    const whereSql = service.buildSegmentWhereSql(TENANT_A, parsed.data);
    expect(whereSql.sql).toContain('ph_city');
    expect(whereSql.sql).toContain('GROUP BY');
    expect(whereSql.sql).toContain('HAVING');
    expect(whereSql.sql).not.toContain('BOOL_OR');
    expect(whereSql.sql).toContain('ph."event_category" IN');
  });
});

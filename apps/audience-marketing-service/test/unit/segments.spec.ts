import { describe, expect, it, jest } from '@jest/globals';
import {
  doesProfileMatchSegmentRules,
  parseSegmentRules,
} from '../../src/segments/segment-rules.js';
import { SegmentsService } from '../../src/segments/segments.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const SEGMENT_1 = '22222222-2222-4222-8222-222222222222';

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
});

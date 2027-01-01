import { describe, expect, it } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { mapSubscriptionToResponse } from '../../src/subscriptions/subscriptions.service.js';

describe('mapSubscriptionToResponse', () => {
  it('returns historical priceAtPurchase in nested plan.price even after the live plan price changes', () => {
    const now = new Date('2027-01-01T10:00:00.000Z');
    const subscription = {
      id: 'sub-1',
      tenantId: 'tenant-1',
      planId: 'plan-1',
      status: 'ACTIVE' as const,
      startsAt: new Date('2026-12-20T10:00:00.000Z'),
      endsAt: new Date('2027-01-20T10:00:00.000Z'),
      priceAtPurchase: new Prisma.Decimal('100000.00'),
      planNameAtPurchase: 'Pro Plan (2026)',
      maxActiveEventsAtPurchase: 10,
      maxCampaignsPerMonthAtPurchase: 50,
      createdAt: new Date('2026-12-20T10:00:00.000Z'),
      updatedAt: new Date('2026-12-20T10:00:00.000Z'),
      plan: {
        id: 'plan-1',
        name: 'Pro Plan (2027)',
        description: 'Updated plan description',
        price: new Prisma.Decimal('250000.00'),
        maxActiveEvents: 25,
        maxCampaignsPerMonth: 200,
        status: 'ACTIVE' as const,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2027-01-01T00:00:00.000Z'),
      },
    };

    const result = mapSubscriptionToResponse(subscription, now);

    expect(result.priceAtPurchase).toBe('100000.00');
    expect(result.planNameAtPurchase).toBe('Pro Plan (2026)');
    expect(result.maxActiveEventsAtPurchase).toBe(10);
    expect(result.maxCampaignsPerMonthAtPurchase).toBe(50);
    expect(result.plan).toBeDefined();
    expect(result.plan?.price).toBe('100000.00');
    expect(result.plan?.name).toBe('Pro Plan (2026)');
    expect(result.plan?.maxActiveEvents).toBe(10);
    expect(result.plan?.maxCampaignsPerMonth).toBe(50);
    expect(result.effectiveStatus).toBe('ACTIVE');
    expect(result.isCurrentlyValid).toBe(true);
    // Ensure the underlying Plan record object itself was not mutated.
    expect(subscription.plan.price.toFixed(2)).toBe('250000.00');
    expect(subscription.plan.name).toBe('Pro Plan (2027)');
  });
});

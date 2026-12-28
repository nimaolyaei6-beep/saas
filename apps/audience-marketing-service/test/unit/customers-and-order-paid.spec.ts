import { describe, expect, it, jest } from '@jest/globals';
import {
  formatExactAmount,
  parseNonNegativeBigInt,
} from '../../src/common/utils/money.util.js';
import { CustomersService } from '../../src/customers/customers.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const USER_1 = '22222222-2222-4222-8222-222222222222';
const ORDER_1 = '33333333-3333-4333-8333-333333333333';
const ORDER_2 = '44444444-4444-4444-8444-444444444444';
const SESSION_1 = '55555555-5555-4555-8555-555555555555';
const EVENT_1 = '66666666-6666-4666-8666-666666666666';

function createFakeOrderPaidPrisma() {
  const historyByOrderId = new Map<
    string,
    { id: string; purchasedAt: Date; amount: bigint; eventTitle: string }
  >();
  const profilesByKey = new Map<
    string,
    {
      tenantId: string;
      userId: string;
      firstPurchaseAt: Date;
      lastPurchaseAt: Date;
      purchaseCount: number;
      totalSpent: bigint;
    }
  >();

  const tx = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('INSERT INTO "purchase_history"')) {
        const orderId = String(values[3]);
        const eventTitle = String(values[7]);
        const amount = BigInt(String(values[8]));
        const purchasedAt = values[9] as Date;
        if (historyByOrderId.has(orderId)) {
          return [];
        }
        const id = String(values[0]);
        historyByOrderId.set(orderId, { id, purchasedAt, amount, eventTitle });
        return [{ id }];
      }
      throw new Error(`Unexpected $queryRaw: ${sql}`);
    }),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('INSERT INTO "audience_profiles"')) {
        const tenantId = String(values[1]);
        const userId = String(values[2]);
        const firstAt = values[3] as Date;
        const lastAt = values[4] as Date;
        const amount = BigInt(String(values[5]));
        const key = `${tenantId}:${userId}`;
        const existing = profilesByKey.get(key);
        if (!existing) {
          profilesByKey.set(key, {
            tenantId,
            userId,
            firstPurchaseAt: firstAt,
            lastPurchaseAt: lastAt,
            purchaseCount: 1,
            totalSpent: amount,
          });
        } else {
          existing.firstPurchaseAt =
            existing.firstPurchaseAt <= firstAt ? existing.firstPurchaseAt : firstAt;
          existing.lastPurchaseAt =
            existing.lastPurchaseAt >= lastAt ? existing.lastPurchaseAt : lastAt;
          existing.purchaseCount += 1;
          existing.totalSpent += amount;
        }
        return 1;
      }
      throw new Error(`Unexpected $executeRaw: ${sql}`);
    }),
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    audienceProfile: {
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    purchaseHistory: {
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
  };

  return { prisma, historyByOrderId, profilesByKey, tx };
}

describe('CustomersService & exact money helpers', () => {
  it('preserves exact large integer amounts without floating-point rounding', () => {
    expect(formatExactAmount(9223372036854775807n)).toBe('9223372036854775807');
    expect(formatExactAmount('9223372036854775807')).toBe('9223372036854775807');
    expect(formatExactAmount({ toFixed: () => '10000000000000000005' })).toBe(
      '10000000000000000005',
    );
    expect(() => parseNonNegativeBigInt('100.50')).toThrow();
    expect(() => parseNonNegativeBigInt('-1')).toThrow();
  });

  it('creates AudienceProfile and PurchaseHistory on first OrderPaid and prevents duplicate inflation', async () => {
    const { prisma, historyByOrderId, profilesByKey } = createFakeOrderPaidPrisma();
    const service = new CustomersService(prisma as never);

    const first = await service.recordOrderPaid({
      tenantId: TENANT_A,
      orderId: ORDER_1,
      userId: USER_1,
      sessionId: SESSION_1,
      eventId: EVENT_1,
      eventTitle: 'Tehran Concert',
      eventCategory: 'CONCERT',
      amount: '500000',
      paidAt: '2026-12-20T12:00:00Z',
    });

    expect(first.inserted).toBe(true);
    expect(historyByOrderId.size).toBe(1);
    expect(historyByOrderId.get(ORDER_1)?.eventTitle).toBe('Tehran Concert');
    expect(profilesByKey.get(`${TENANT_A}:${USER_1}`)).toEqual({
      tenantId: TENANT_A,
      userId: USER_1,
      firstPurchaseAt: new Date('2026-12-20T12:00:00Z'),
      lastPurchaseAt: new Date('2026-12-20T12:00:00Z'),
      purchaseCount: 1,
      totalSpent: 500000n,
    });

    const duplicate = await service.recordOrderPaid({
      tenantId: TENANT_A,
      orderId: ORDER_1,
      userId: USER_1,
      sessionId: SESSION_1,
      eventId: EVENT_1,
      eventTitle: 'Renamed Concert',
      eventCategory: 'CONCERT',
      amount: '500000',
      paidAt: '2026-12-25T12:00:00Z',
    });

    expect(duplicate.inserted).toBe(false);
    expect(historyByOrderId.size).toBe(1);
    expect(historyByOrderId.get(ORDER_1)?.eventTitle).toBe('Tehran Concert');
    expect(profilesByKey.get(`${TENANT_A}:${USER_1}`)?.purchaseCount).toBe(1);
    expect(profilesByKey.get(`${TENANT_A}:${USER_1}`)?.totalSpent).toBe(500000n);
    expect(profilesByKey.get(`${TENANT_A}:${USER_1}`)?.lastPurchaseAt).toEqual(
      new Date('2026-12-20T12:00:00Z'),
    );
  });

  it('maintains earliest first_purchase_at and latest last_purchase_at under out-of-order delivery', async () => {
    const { prisma, profilesByKey } = createFakeOrderPaidPrisma();
    const service = new CustomersService(prisma as never);

    await service.recordOrderPaid({
      tenantId: TENANT_A,
      orderId: ORDER_2,
      userId: USER_1,
      sessionId: SESSION_1,
      eventId: EVENT_1,
      eventTitle: 'Later Show',
      eventCategory: 'THEATER',
      amount: '9223372036854775807',
      paidAt: '2026-12-22T15:00:00Z',
    });

    await service.recordOrderPaid({
      tenantId: TENANT_A,
      orderId: ORDER_1,
      userId: USER_1,
      sessionId: SESSION_1,
      eventId: EVENT_1,
      eventTitle: 'Earlier Show',
      eventCategory: 'CONCERT',
      amount: '100',
      paidAt: '2026-12-10T09:00:00Z',
    });

    const profile = profilesByKey.get(`${TENANT_A}:${USER_1}`)!;
    expect(profile.purchaseCount).toBe(2);
    expect(profile.totalSpent).toBe(9223372036854775907n);
    expect(profile.firstPurchaseAt).toEqual(new Date('2026-12-10T09:00:00Z'));
    expect(profile.lastPurchaseAt).toEqual(new Date('2026-12-22T15:00:00Z'));
  });

  it('throws CUSTOMER_NOT_FOUND when querying unknown customer in tenant', async () => {
    const { prisma } = createFakeOrderPaidPrisma();
    const service = new CustomersService(prisma as never);

    await expect(service.getCustomer(TENANT_A, USER_1)).rejects.toMatchObject({
      code: 'CUSTOMER_NOT_FOUND',
    });
  });
});

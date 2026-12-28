import { z } from 'zod';
import { EVENT_CATEGORIES, type EventCategory } from '../common/constants/event-categories.js';

const NON_NEGATIVE_INT_STRING_REGEX = /^\d+$/;
export const MAX_PG_NUMERIC_38_0_DIGITS = 38;
export const MAX_PG_NUMERIC_38_0 = 10n ** BigInt(MAX_PG_NUMERIC_38_0_DIGITS) - 1n;

function normalizeUnsignedIntString(value: string): string {
  return value.replace(/^0+(?=\d)/, '');
}

export const segmentRulesSchema = z
  .object({
    eventCategories: z
      .array(z.enum(EVENT_CATEGORIES))
      .min(1, 'eventCategories must contain at least one category when provided')
      .max(EVENT_CATEGORIES.length)
      .transform((categories): EventCategory[] => [...new Set(categories)])
      .optional(),
    minPurchaseCount: z
      .number()
      .int('minPurchaseCount must be an integer')
      .min(1, 'minPurchaseCount must be at least 1')
      .optional(),
    minTotalSpent: z
      .string()
      .regex(
        NON_NEGATIVE_INT_STRING_REGEX,
        'minTotalSpent must be a non-negative integer decimal string',
      )
      .transform(normalizeUnsignedIntString)
      .refine(
        (normalized) => normalized.length <= MAX_PG_NUMERIC_38_0_DIGITS,
        `minTotalSpent must not exceed PostgreSQL numeric(${MAX_PG_NUMERIC_38_0_DIGITS}, 0) maximum (${MAX_PG_NUMERIC_38_0.toString(10)})`,
      )
      .optional(),
  })
  .strict();

export type SegmentRules = z.infer<typeof segmentRulesSchema>;

export function parseSegmentRules(raw: unknown): {
  success: true;
  data: SegmentRules;
} | {
  success: false;
  issues: string[];
} {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      success: false,
      issues: ['rules must be a JSON object'],
    };
  }

  const parsed = segmentRulesSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      issues: parsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${path}${issue.message}`;
      }),
    };
  }

  return { success: true, data: parsed.data };
}

/**
 * Pure reference evaluator matching the exact PostgreSQL segment query semantics:
 * - All provided criteria are combined with AND.
 * - eventCategories uses OR semantics against the customer's successful purchases.
 * - minPurchaseCount and minTotalSpent apply to the customer's total Tenant stats.
 * - Empty {} matches every customer with an AudienceProfile in the Tenant.
 */
export function doesProfileMatchSegmentRules(
  rules: SegmentRules,
  profile: {
    purchaseCount: number;
    totalSpent: string | bigint;
    purchasedCategories: readonly string[];
  },
): boolean {
  if (
    rules.minPurchaseCount !== undefined &&
    profile.purchaseCount < rules.minPurchaseCount
  ) {
    return false;
  }

  if (rules.minTotalSpent !== undefined) {
    const spent =
      typeof profile.totalSpent === 'bigint'
        ? profile.totalSpent
        : BigInt(profile.totalSpent);
    if (spent < BigInt(rules.minTotalSpent)) {
      return false;
    }
  }

  if (rules.eventCategories !== undefined && rules.eventCategories.length > 0) {
    const wanted = new Set<string>(rules.eventCategories);
    const hasMatch = profile.purchasedCategories.some((cat) => wanted.has(cat));
    if (!hasMatch) {
      return false;
    }
  }

  return true;
}

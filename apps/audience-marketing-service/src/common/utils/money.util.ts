export const MAX_PG_BIGINT = 9223372036854775807n;

const NON_NEGATIVE_INT_REGEX = /^\d+$/;

/**
 * Formats any Prisma Decimal, BigInt, or integer decimal string as an exact
 * integer decimal string without passing through JavaScript floating-point Number.
 */
export function formatExactAmount(value: unknown): string {
  if (typeof value === 'bigint') {
    return value.toString(10);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!NON_NEGATIVE_INT_REGEX.test(trimmed)) {
      throw new Error(`Invalid non-negative integer decimal string: "${trimmed}"`);
    }
    return BigInt(trimmed).toString(10);
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toFixed' in value &&
    typeof (value as { toFixed: unknown }).toFixed === 'function'
  ) {
    const fixed = (value as { toFixed: (digits: number) => string }).toFixed(0);
    if (!NON_NEGATIVE_INT_REGEX.test(fixed)) {
      throw new Error(`Invalid non-negative decimal amount: "${fixed}"`);
    }
    return BigInt(fixed).toString(10);
  }
  throw new Error('Amount must be a bigint, exact integer decimal string, or Decimal');
}

export function isValidNonNegativeIntegerString(value: string): boolean {
  return NON_NEGATIVE_INT_REGEX.test(value);
}

/**
 * Parses a non-negative exact decimal string into a BigInt for comparison or math
 * without floating-point rounding.
 */
export function parseNonNegativeBigInt(value: string): bigint {
  const trimmed = value.trim();
  if (!NON_NEGATIVE_INT_REGEX.test(trimmed)) {
    throw new Error(`Invalid non-negative integer decimal string: "${trimmed}"`);
  }
  return BigInt(trimmed);
}

export function formatUtcYearMonth(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function getUtcMonthBounds(now: Date): {
  monthStart: Date;
  nextMonthStart: Date;
  monthKey: string;
} {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const monthStart = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
  const nextMonthStart = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0));
  return {
    monthStart,
    nextMonthStart,
    monthKey: formatUtcYearMonth(now),
  };
}

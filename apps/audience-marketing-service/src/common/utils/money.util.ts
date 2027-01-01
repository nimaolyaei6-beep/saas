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

export const BUSINESS_TIMEZONE = 'Asia/Tehran';

const TEHRAN_DATETIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function getTehranOffsetMs(utcMs: number): number {
  const parts = TEHRAN_DATETIME_FORMATTER.formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - utcMs;
}

function tehranLocalDateTimeToUtc(year: number, monthIndex: number, day: number): Date {
  const guessUtc = Date.UTC(year, monthIndex, day, 0, 0, 0, 0);
  const firstOffset = getTehranOffsetMs(guessUtc);
  const refinedUtc = guessUtc - firstOffset;
  const secondOffset = getTehranOffsetMs(refinedUtc);
  return new Date(guessUtc - secondOffset);
}

/**
 * Computes [monthStart, nextMonthStart) UTC bounds for the current Gregorian
 * calendar month in Asia/Tehran.
 */
export function getTehranMonthBounds(now: Date): {
  monthStart: Date;
  nextMonthStart: Date;
  monthKey: string;
} {
  const parts = TEHRAN_DATETIME_FORMATTER.formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? '1970');
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? '1');
  const monthStart = tehranLocalDateTimeToUtc(year, month - 1, 1);
  const nextMonthStart = tehranLocalDateTimeToUtc(year, month, 1);
  const monthKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  return { monthStart, nextMonthStart, monthKey };
}

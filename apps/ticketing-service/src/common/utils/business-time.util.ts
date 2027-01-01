export const BUSINESS_TIMEZONE = 'Asia/Tehran';

const TEHRAN_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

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

export interface TehranDateParts {
  year: number;
  month: number;
  day: number;
}

export function formatDateInTehran(instant: Date): string {
  const parts = TEHRAN_DATE_FORMATTER.formatToParts(instant);
  const year = parts.find((p) => p.type === 'year')?.value ?? '';
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  return `${year}-${month}-${day}`;
}

export function parseIsoDateOnly(dateStr: string): TehranDateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function getTimezoneOffsetMs(utcMs: number): number {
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

/**
 * Converts a local midnight date (YYYY-MM-DD 00:00:00.000) in Asia/Tehran to UTC Date.
 */
export function tehranStartOfDayUtc(dateStr: string): Date {
  const parsed = parseIsoDateOnly(dateStr);
  if (!parsed) {
    throw new Error(`Invalid YYYY-MM-DD date: ${dateStr}`);
  }
  const guessUtc = Date.UTC(parsed.year, parsed.month - 1, parsed.day, 0, 0, 0, 0);
  const firstOffset = getTimezoneOffsetMs(guessUtc);
  const refinedUtc = guessUtc - firstOffset;
  const secondOffset = getTimezoneOffsetMs(refinedUtc);
  return new Date(guessUtc - secondOffset);
}

/**
 * Returns [startUtc, endExclusiveUtc) bounds covering inclusive YYYY-MM-DD dates in Asia/Tehran.
 */
export function getTehranDateRangeUtcBounds(
  fromDate: string,
  toDate: string,
): { startUtc: Date; endExclusiveUtc: Date } {
  const toParts = parseIsoDateOnly(toDate);
  if (!toParts) {
    throw new Error(`Invalid YYYY-MM-DD date: ${toDate}`);
  }
  const nextDayProbe = new Date(Date.UTC(toParts.year, toParts.month - 1, toParts.day + 1));
  const nextDayStr = [
    String(nextDayProbe.getUTCFullYear()).padStart(4, '0'),
    String(nextDayProbe.getUTCMonth() + 1).padStart(2, '0'),
    String(nextDayProbe.getUTCDate()).padStart(2, '0'),
  ].join('-');

  return {
    startUtc: tehranStartOfDayUtc(fromDate),
    endExclusiveUtc: tehranStartOfDayUtc(nextDayStr),
  };
}

/**
 * Returns the Saturday-start week bucket key (YYYY-MM-DD) for an instant in Asia/Tehran.
 * Iranian business weeks run Saturday (day 6) through Friday (day 5).
 */
export function getTehranSaturdayWeekKey(instant: Date): string {
  const localDate = formatDateInTehran(instant);
  const parsed = parseIsoDateOnly(localDate);
  if (!parsed) {
    return localDate;
  }
  const utcDay = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day));
  // JS getUTCDay(): Sun=0, Mon=1, Tue=2, Wed=3, Thu=4, Fri=5, Sat=6
  const daysSinceSaturday = (utcDay.getUTCDay() + 1) % 7;
  utcDay.setUTCDate(utcDay.getUTCDate() - daysSinceSaturday);
  return [
    String(utcDay.getUTCFullYear()).padStart(4, '0'),
    String(utcDay.getUTCMonth() + 1).padStart(2, '0'),
    String(utcDay.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

export function getTehranMonthKey(instant: Date): string {
  return formatDateInTehran(instant).slice(0, 7);
}

export function getTehranYearKey(instant: Date): string {
  return formatDateInTehran(instant).slice(0, 4);
}

export function addDaysToDateOnly(dateStr: string, days: number): string {
  const parsed = parseIsoDateOnly(dateStr);
  if (!parsed) {
    throw new Error(`Invalid YYYY-MM-DD date: ${dateStr}`);
  }
  const d = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
  return [
    String(d.getUTCFullYear()).padStart(4, '0'),
    String(d.getUTCMonth() + 1).padStart(2, '0'),
    String(d.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

export const BUSINESS_TIMEZONE = 'Asia/Tehran';

const TEHRAN_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Returns today's calendar date (YYYY-MM-DD) in Asia/Tehran.
 */
export function getTodayDateStringInTehran(now: Date = new Date()): string {
  const parts = TEHRAN_DATE_FORMATTER.formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value ?? '';
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  return `${year}-${month}-${day}`;
}

/**
 * Returns true if a YYYY-MM-DD date string is strictly before today in Asia/Tehran.
 */
export function isDateBeforeTodayInTehran(
  dateString: string,
  now: Date = new Date(),
): boolean {
  const today = getTodayDateStringInTehran(now);
  return dateString < today;
}

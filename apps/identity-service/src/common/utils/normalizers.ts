const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
const ARABIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

export function toAsciiDigits(input: string): string {
  let result = input;
  for (let i = 0; i < 10; i++) {
    result = result.replaceAll(PERSIAN_DIGITS[i], String(i));
    result = result.replaceAll(ARABIC_DIGITS[i], String(i));
  }
  return result;
}

/**
 * Normalizes phone numbers consistently before lookup or persistence.
 * Converts Persian/Arabic digits to ASCII, strips formatting characters,
 * and normalizes common Iranian prefixes (+98 / 0098 / 98 / 09...) to E.164 (+989...).
 */
export function normalizePhone(raw: string): string {
  const ascii = toAsciiDigits(raw).trim();
  const stripped = ascii.replace(/[\s\-().]/g, '');

  if (stripped.startsWith('00')) {
    return `+${stripped.slice(2)}`;
  }
  if (/^09\d{9}$/.test(stripped)) {
    return `+98${stripped.slice(1)}`;
  }
  if (/^98\d{10}$/.test(stripped)) {
    return `+${stripped}`;
  }
  if (/^9\d{9}$/.test(stripped)) {
    return `+98${stripped}`;
  }
  return stripped;
}

/**
 * Normalizes email addresses to lowercase trimmed form.
 * Returns null for empty or undefined inputs so PostgreSQL allows multiple NULL emails.
 */
export function normalizeEmail(raw?: string | null): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length === 0 ? null : trimmed;
}

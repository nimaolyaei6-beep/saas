import { randomBytes } from 'node:crypto';

const PERSIAN_TO_LATIN: Record<string, string> = {
  ا: 'a',
  آ: 'a',
  أ: 'a',
  إ: 'e',
  ء: '',
  ئ: 'y',
  ؤ: 'o',
  ب: 'b',
  پ: 'p',
  ت: 't',
  ث: 's',
  ج: 'j',
  چ: 'ch',
  ح: 'h',
  خ: 'kh',
  د: 'd',
  ذ: 'z',
  ر: 'r',
  ز: 'z',
  ژ: 'zh',
  س: 's',
  ش: 'sh',
  ص: 's',
  ض: 'z',
  ط: 't',
  ظ: 'z',
  ع: 'a',
  غ: 'gh',
  ف: 'f',
  ق: 'q',
  ک: 'k',
  ك: 'k',
  گ: 'g',
  ل: 'l',
  م: 'm',
  ن: 'n',
  و: 'v',
  ه: 'h',
  ة: 'h',
  ی: 'y',
  ي: 'y',
  ى: 'y',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '\u200c': '-', // ZWNJ
};

export const MAX_SLUG_LENGTH = 180;

/**
 * Transliterates Persian/Arabic text and produces a URL-friendly ASCII slug.
 */
export function slugifyOrganizationName(input: string): string {
  const transliterated = Array.from(input.trim())
    .map((ch) => (ch in PERSIAN_TO_LATIN ? PERSIAN_TO_LATIN[ch] : ch))
    .join('');

  const cleaned = transliterated
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');

  const trimmed = cleaned.slice(0, 160).replace(/-+$/g, '');
  if (trimmed.length === 0) {
    return `tenant-${randomBytes(4).toString('hex')}`;
  }
  return trimmed;
}

/**
 * Normalizes an explicitly provided slug while preserving strict URL-safe characters.
 */
export function normalizeExplicitSlug(slug: string): string {
  return slugifyOrganizationName(slug);
}

/**
 * Appends a numeric or random collision suffix while keeping total length <= 180.
 */
export function buildCollisionSlug(baseSlug: string, attempt: number): string {
  const suffix = attempt <= 20 ? `-${attempt}` : `-${randomBytes(3).toString('hex')}`;
  const maxBase = MAX_SLUG_LENGTH - suffix.length;
  const trimmedBase = baseSlug.slice(0, maxBase).replace(/-+$/g, '');
  return `${trimmedBase || 'tenant'}${suffix}`;
}

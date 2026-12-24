import { normalizeEmail, normalizePhone, toAsciiDigits } from '../../src/common/utils/normalizers.js';
import {
  buildCollisionSlug,
  MAX_SLUG_LENGTH,
  normalizeExplicitSlug,
  slugifyOrganizationName,
} from '../../src/tenants/slug.util.js';

describe('Normalizers and Persian Slug Generator', () => {
  it('converts Persian and Arabic-Indic digits to ASCII', () => {
    expect(toAsciiDigits('۰۹۱۲۳۴۵۶۷۸۹')).toBe('09123456789');
    expect(toAsciiDigits('٠٩١٢٣٤٥٦٧٨٩')).toBe('09123456789');
  });

  it('normalizes Iranian and formatted phone numbers consistently', () => {
    expect(normalizePhone('۰۹۱۲ ۳۴۵-۶۷۸۹')).toBe('+989123456789');
    expect(normalizePhone('09123456789')).toBe('+989123456789');
    expect(normalizePhone('00989123456789')).toBe('+989123456789');
    expect(normalizePhone('989123456789')).toBe('+989123456789');
    expect(normalizePhone('9123456789')).toBe('+989123456789');
    expect(normalizePhone('+98 (912) 345-6789')).toBe('+989123456789');
  });

  it('normalizes email addresses to lowercase trimmed form and empty values to null', () => {
    expect(normalizeEmail('  Ali.Rezaei@Example.COM ')).toBe('ali.rezaei@example.com');
    expect(normalizeEmail('')).toBeNull();
    expect(normalizeEmail('   ')).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
    expect(normalizeEmail(undefined)).toBeNull();
  });

  it('generates URL-friendly slugs from Persian organization names', () => {
    const slug = slugifyOrganizationName('موسسه رویداد تهران');
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(slug).toBe('mvssh-rvydad-thran');
  });

  it('handles ZWNJ and punctuation cleanly', () => {
    expect(slugifyOrganizationName('رویداد‌های بزرگ ۱۴۰۵!')).toBe('rvydad-hay-bzrg-1405');
    expect(normalizeExplicitSlug('Tehran Events 2026')).toBe('tehran-events-2026');
  });

  it('enforces maximum slug length on collision suffixes', () => {
    const longBase = 'a'.repeat(200);
    const collided = buildCollisionSlug(longBase, 2);
    expect(collided.length).toBeLessThanOrEqual(MAX_SLUG_LENGTH);
    expect(collided.endsWith('-2')).toBe(true);
  });
});

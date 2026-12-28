import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Timing-safe string comparison using fixed-length SHA-256 digests so
 * input length differences cannot leak secret length information.
 */
export function timingSafeSecretEqual(
  provided: string | undefined | null,
  expected: string | undefined | null,
): boolean {
  if (typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }
  if (provided.length === 0 || expected.length === 0) {
    return false;
  }
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

import { timingSafeSecretEqual } from '../../src/common/utils/secret-compare.util.js';

describe('timingSafeSecretEqual', () => {
  it('returns true for identical non-empty secrets', () => {
    expect(timingSafeSecretEqual('super-secret-value-123', 'super-secret-value-123')).toBe(true);
  });

  it('returns false for different secrets including differing lengths', () => {
    expect(timingSafeSecretEqual('short', 'super-secret-value-123')).toBe(false);
    expect(timingSafeSecretEqual('super-secret-value-124', 'super-secret-value-123')).toBe(false);
  });

  it('returns false for empty, undefined, or null values', () => {
    expect(timingSafeSecretEqual('', '')).toBe(false);
    expect(timingSafeSecretEqual(undefined, 'secret')).toBe(false);
    expect(timingSafeSecretEqual(null, 'secret')).toBe(false);
    expect(timingSafeSecretEqual('secret', undefined)).toBe(false);
  });
});

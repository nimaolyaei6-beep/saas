import { validateEnv } from '../../src/config/env.validation.js';

const VALID_BASE_ENV = {
  NODE_ENV: 'production',
  IDENTITY_PORT: '3001',
  IDENTITY_DATABASE_URL: 'postgresql://app:strongpass@db:5432/identity_db?schema=public',
  JWT_SECRET: 'a9f8e7d6c5b4a39281706f5e4d3c2b1a09182736455463728190abcdef123456',
  INTERNAL_SERVICE_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  CORS_ORIGINS: 'https://panel.example.com, *, https://admin.example.com',
};

describe('validateEnv', () => {
  it('accepts valid production configuration and strips wildcard CORS', () => {
    const config = validateEnv(VALID_BASE_ENV);
    expect(config.IDENTITY_PORT).toBe(3001);
    expect(config.JWT_ACCESS_EXPIRES_MINUTES).toBe(60);
    expect(config.DEFAULT_SUBSCRIPTION_DAYS).toBe(30);
    expect(config.CORS_ORIGINS).toEqual([
      'https://panel.example.com',
      'https://admin.example.com',
    ]);
  });

  it('rejects weak or placeholder secrets in production without leaking secret values', () => {
    expect(() =>
      validateEnv({
        ...VALID_BASE_ENV,
        JWT_SECRET: 'short',
      }),
    ).toThrow(/JWT_SECRET must be at least 32 characters/);

    expect(() =>
      validateEnv({
        ...VALID_BASE_ENV,
        INTERNAL_SERVICE_KEY: 'change_me_to_something_longer_than_32_characters',
      }),
    ).toThrow(/INTERNAL_SERVICE_KEY must be at least 32 characters/);
  });

  it('rejects missing or non-postgres database URL', () => {
    expect(() =>
      validateEnv({
        ...VALID_BASE_ENV,
        IDENTITY_DATABASE_URL: 'mysql://root:pass@localhost:3306/db',
      }),
    ).toThrow(/IDENTITY_DATABASE_URL must be a valid PostgreSQL connection URL/);
  });

  it('rejects invalid numeric values for subscription days', () => {
    expect(() =>
      validateEnv({
        ...VALID_BASE_ENV,
        DEFAULT_SUBSCRIPTION_DAYS: '0',
      }),
    ).toThrow(/DEFAULT_SUBSCRIPTION_DAYS must be a positive integer/);
  });
});

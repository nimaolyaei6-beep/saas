import { resolveIdentityDatabaseUrl, validateEnv } from '../../src/config/env.validation.js';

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

  it('encodes special characters in POSTGRES_* when constructing IDENTITY_DATABASE_URL', () => {
    const encoded = resolveIdentityDatabaseUrl({
      POSTGRES_HOST: 'identity-postgres',
      POSTGRES_PORT: '5432',
      POSTGRES_USER: 'app@user',
      POSTGRES_PASSWORD: 'p:a/s#s?w%o+rd',
      POSTGRES_DB: 'identity db',
    });
    expect(encoded).toBe(
      'postgresql://app%40user:p%3Aa%2Fs%23s%3Fw%25o%2Brd@identity-postgres:5432/identity%20db?schema=public',
    );
    const parsed = new URL(encoded);
    expect(decodeURIComponent(parsed.password)).toBe('p:a/s#s?w%o+rd');

    const config = validateEnv({
      ...VALID_BASE_ENV,
      IDENTITY_DATABASE_URL: '',
      POSTGRES_HOST: 'identity-postgres',
      POSTGRES_PORT: '5432',
      POSTGRES_USER: 'app@user',
      POSTGRES_PASSWORD: 'p:a/s#s?w%o+rd',
      POSTGRES_DB: 'identity_db',
    });
    expect(config.IDENTITY_DATABASE_URL).toContain('p%3Aa%2Fs%23s%3Fw%25o%2Brd');
  });

  it('gives explicit IDENTITY_DATABASE_URL precedence over POSTGRES_* variables', () => {
    const url = resolveIdentityDatabaseUrl({
      IDENTITY_DATABASE_URL: 'postgresql://explicit:pass@custom:5439/id_db',
      POSTGRES_HOST: 'ignored',
      POSTGRES_USER: 'ignored',
      POSTGRES_PASSWORD: 'ignored',
      POSTGRES_DB: 'ignored',
    });
    expect(url).toBe('postgresql://explicit:pass@custom:5439/id_db');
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

  it('prefers explicit PORT over IDENTITY_PORT for managed runtimes and rejects invalid PORT', () => {
    expect(
      validateEnv({ ...VALID_BASE_ENV, PORT: '3000', IDENTITY_PORT: '3001' }).IDENTITY_PORT,
    ).toBe(3000);
    expect(
      validateEnv({ ...VALID_BASE_ENV, PORT: '  ', IDENTITY_PORT: '3001' }).IDENTITY_PORT,
    ).toBe(3001);
    expect(() =>
      validateEnv({ ...VALID_BASE_ENV, PORT: '70000' }),
    ).toThrow(/PORT must be between 1 and 65535/);
  });

  it('defaults SWAGGER_ENABLED to false in production, true in development, and rejects invalid booleans', () => {
    expect(validateEnv(VALID_BASE_ENV).SWAGGER_ENABLED).toBe(false);
    expect(
      validateEnv({ ...VALID_BASE_ENV, NODE_ENV: 'development' }).SWAGGER_ENABLED,
    ).toBe(true);
    expect(() =>
      validateEnv({ ...VALID_BASE_ENV, SWAGGER_ENABLED: 'yes' }),
    ).toThrow(/SWAGGER_ENABLED must be a boolean/);
  });
});

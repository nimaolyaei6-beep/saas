import { resolveEventDatabaseUrl, validateEnv } from '../../src/config/env.validation.js';

const baseValidEnv: Record<string, unknown> = {
  NODE_ENV: 'development',
  EVENT_MANAGEMENT_PORT: '3002',
  EVENT_DATABASE_URL: 'postgresql://event_app:localdevpass@localhost:5433/event_db?schema=public',
  JWT_SECRET: 'dev-jwt-secret-key-at-least-32-characters',
  INTERNAL_SERVICE_KEY: 'dev-internal-key-at-least-32-characters',
  IDENTITY_SERVICE_URL: 'http://localhost:3001/',
  TICKETING_SERVICE_URL: 'http://localhost:3003/',
  CORS_ORIGINS: 'http://localhost:3000, *, http://localhost:5173',
  SWAGGER_ENABLED: 'true',
};

describe('event-management env validation', () => {
  it('accepts valid development configuration and normalizes URLs/CORS', () => {
    const config = validateEnv(baseValidEnv);

    expect(config.EVENT_MANAGEMENT_PORT).toBe(3002);
    expect(config.IDENTITY_SERVICE_URL).toBe('http://localhost:3001');
    expect(config.TICKETING_SERVICE_URL).toBe('http://localhost:3003');
    expect(config.SERVICE_HTTP_TIMEOUT_MS).toBe(5000);
    expect(config.CORS_ORIGINS).toEqual(['http://localhost:3000', 'http://localhost:5173']);
    expect(config.SWAGGER_ENABLED).toBe(true);
  });

  it('safely URL-encodes special characters when building DB URL from EVENT_POSTGRES_*', () => {
    const url = resolveEventDatabaseUrl({
      EVENT_POSTGRES_HOST: 'event-postgres',
      EVENT_POSTGRES_PORT: '5432',
      EVENT_POSTGRES_USER: 'event@user',
      EVENT_POSTGRES_PASSWORD: 'p@ss:w/ord#1?2&3+4%5',
      EVENT_POSTGRES_DB: 'event_db',
    });

    const parsed = new URL(url);
    expect(parsed.protocol).toBe('postgresql:');
    expect(decodeURIComponent(parsed.username)).toBe('event@user');
    expect(decodeURIComponent(parsed.password)).toBe('p@ss:w/ord#1?2&3+4%5');
    expect(parsed.hostname).toBe('event-postgres');
    expect(parsed.port).toBe('5432');
    expect(parsed.pathname).toBe('/event_db');
  });

  it('prefers explicit EVENT_DATABASE_URL over EVENT_POSTGRES_* components', () => {
    const url = resolveEventDatabaseUrl({
      EVENT_DATABASE_URL: 'postgresql://custom:pass@db.internal:5432/custom_db',
      EVENT_POSTGRES_HOST: 'event-postgres',
      EVENT_POSTGRES_USER: 'event_app',
      EVENT_POSTGRES_PASSWORD: 'ignored',
      EVENT_POSTGRES_DB: 'event_db',
    });
    expect(url).toBe('postgresql://custom:pass@db.internal:5432/custom_db');
  });

  it('requires valid TICKETING_SERVICE_URL and rejects malformed URLs', () => {
    const config = validateEnv({
      ...baseValidEnv,
      TICKETING_SERVICE_URL: 'http://ticketing-service:3003/',
    });
    expect(config.TICKETING_SERVICE_URL).toBe('http://ticketing-service:3003');

    expect(() =>
      validateEnv({ ...baseValidEnv, TICKETING_SERVICE_URL: '' }),
    ).toThrow(/TICKETING_SERVICE_URL/);

    expect(() =>
      validateEnv({ ...baseValidEnv, TICKETING_SERVICE_URL: 'ftp://invalid' }),
    ).toThrow(/TICKETING_SERVICE_URL/);
  });

  it('fails on missing required configuration variables', () => {
    expect(() => validateEnv({})).toThrow(/EVENT_DATABASE_URL/);
    expect(() => validateEnv({})).toThrow(/JWT_SECRET/);
    expect(() => validateEnv({})).toThrow(/INTERNAL_SERVICE_KEY/);
    expect(() => validateEnv({})).toThrow(/IDENTITY_SERVICE_URL/);
    expect(() => validateEnv({})).toThrow(/TICKETING_SERVICE_URL/);
  });

  it('rejects weak/placeholder secrets containing forbidden substrings in production', () => {
    expect(() =>
      validateEnv({
        ...baseValidEnv,
        NODE_ENV: 'production',
        JWT_SECRET: 'aaaaaaaaaaaaaaaa_change_me_bbbbbbbbbbbb',
        INTERNAL_SERVICE_KEY: '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c',
      }),
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      validateEnv({
        ...baseValidEnv,
        NODE_ENV: 'production',
        JWT_SECRET: '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c',
        INTERNAL_SERVICE_KEY: 'my_long_placeholder_secret_value_123456',
      }),
    ).toThrow(/INTERNAL_SERVICE_KEY/);
  });

  it('throws on invalid boolean strings for SWAGGER_ENABLED and enforces prod/dev defaults', () => {
    expect(() =>
      validateEnv({ ...baseValidEnv, SWAGGER_ENABLED: 'yes' }),
    ).toThrow(/SWAGGER_ENABLED/);

    const devBase: Record<string, unknown> = { ...baseValidEnv };
    delete devBase.SWAGGER_ENABLED;
    expect(validateEnv(devBase).SWAGGER_ENABLED).toBe(true);

    const prodBase: Record<string, unknown> = {
      ...devBase,
      NODE_ENV: 'production',
      JWT_SECRET: 'ab7f8e9d0c1b2a3f4e5d6c7b8a9f0e1d2c3b4a5f6e7d8c9b',
      INTERNAL_SERVICE_KEY: 'fe9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f',
    };
    expect(validateEnv(prodBase).SWAGGER_ENABLED).toBe(false);
  });

  it('rejects invalid NODE_ENV values and accepts only development, production, or test', () => {
    expect(() =>
      validateEnv({ ...baseValidEnv, NODE_ENV: 'staging' }),
    ).toThrow(/NODE_ENV/);

    expect(validateEnv({ ...baseValidEnv, NODE_ENV: 'test' }).NODE_ENV).toBe('test');
    expect(validateEnv({ ...baseValidEnv, NODE_ENV: undefined }).NODE_ENV).toBe('development');
  });
});

import {
  resolveRabbitMqUrl,
  resolveTicketingDatabaseUrl,
  validateEnv,
} from '../../src/config/env.validation.js';

const baseValidEnv: Record<string, unknown> = {
  NODE_ENV: 'development',
  TICKETING_PORT: '3003',
  TICKETING_DATABASE_URL:
    'postgresql://ticketing_app:localpass@localhost:5434/ticketing_db?schema=public',
  JWT_SECRET: 'dev-jwt-secret-key-at-least-32-characters',
  INTERNAL_SERVICE_KEY: 'dev-internal-key-at-least-32-characters',
  IDENTITY_SERVICE_URL: 'http://localhost:3001/',
  EVENT_MANAGEMENT_SERVICE_URL: 'http://localhost:3002/',
  RABBITMQ_URL: 'amqp://saas_broker:localpass@localhost:5672',
  CORS_ORIGINS: 'http://localhost:3000, *, http://localhost:5173',
  SWAGGER_ENABLED: 'true',
};

describe('ticketing env validation', () => {
  it('accepts valid configuration and normalizes URLs and CORS', () => {
    const config = validateEnv(baseValidEnv);

    expect(config.TICKETING_PORT).toBe(3003);
    expect(config.IDENTITY_SERVICE_URL).toBe('http://localhost:3001');
    expect(config.EVENT_MANAGEMENT_SERVICE_URL).toBe('http://localhost:3002');
    expect(config.RABBITMQ_URL).toBe('amqp://saas_broker:localpass@localhost:5672');
    expect(config.CORS_ORIGINS).toEqual(['http://localhost:3000', 'http://localhost:5173']);
    expect(config.SWAGGER_ENABLED).toBe(true);
  });

  it('safely URL-encodes special characters when constructing DB and RabbitMQ URLs', () => {
    const dbUrl = resolveTicketingDatabaseUrl({
      TICKETING_POSTGRES_HOST: 'ticketing-postgres',
      TICKETING_POSTGRES_PORT: '5432',
      TICKETING_POSTGRES_USER: 'tick@user',
      TICKETING_POSTGRES_PASSWORD: 'p@ss:w/ord#1?2&3+4%5',
      TICKETING_POSTGRES_DB: 'ticketing_db',
    });
    const parsedDb = new URL(dbUrl);
    expect(decodeURIComponent(parsedDb.username)).toBe('tick@user');
    expect(decodeURIComponent(parsedDb.password)).toBe('p@ss:w/ord#1?2&3+4%5');
    expect(parsedDb.pathname).toBe('/ticketing_db');

    const amqpUrl = resolveRabbitMqUrl({
      RABBITMQ_HOST: 'rabbitmq',
      RABBITMQ_PORT: '5672',
      RABBITMQ_DEFAULT_USER: 'broker@user',
      RABBITMQ_DEFAULT_PASS: 'r@bb:it/pass#1?2&3',
      RABBITMQ_VHOST: 'events',
    });
    const parsedAmqp = new URL(amqpUrl);
    expect(parsedAmqp.protocol).toBe('amqp:');
    expect(decodeURIComponent(parsedAmqp.username)).toBe('broker@user');
    expect(decodeURIComponent(parsedAmqp.password)).toBe('r@bb:it/pass#1?2&3');
    expect(parsedAmqp.pathname).toBe('/events');
  });

  it('fails on missing required environment variables', () => {
    expect(() => validateEnv({})).toThrow(/TICKETING_DATABASE_URL/);
    expect(() => validateEnv({})).toThrow(/JWT_SECRET/);
    expect(() => validateEnv({})).toThrow(/INTERNAL_SERVICE_KEY/);
    expect(() => validateEnv({})).toThrow(/IDENTITY_SERVICE_URL/);
    expect(() => validateEnv({})).toThrow(/EVENT_MANAGEMENT_SERVICE_URL/);
    expect(() => validateEnv({})).toThrow(/RABBITMQ_URL/);
  });

  it('rejects weak secrets in production and invalid URLs/booleans', () => {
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
        RABBITMQ_URL: 'http://localhost:5672',
      }),
    ).toThrow(/RABBITMQ_URL/);

    expect(() =>
      validateEnv({
        ...baseValidEnv,
        SWAGGER_ENABLED: 'maybe',
      }),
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
});

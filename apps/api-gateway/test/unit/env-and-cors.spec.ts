import { describe, expect, it } from '@jest/globals';
import {
  buildGatewayCorsOptions,
  GATEWAY_CORS_ALLOWED_HEADERS,
  GATEWAY_CORS_EXPOSED_HEADERS,
} from '../../src/config/cors.config.js';
import { parseCorsOrigins, validateEnv } from '../../src/config/env.validation.js';

describe('validateEnv', () => {
  it('succeeds with defaults and requires no JWT, DB, RabbitMQ, or internal secrets', () => {
    const config = validateEnv({});
    expect(config.NODE_ENV).toBe('development');
    expect(config.API_GATEWAY_PORT).toBe(3000);
    expect(config.API_GATEWAY_TIMEOUT_MS).toBe(10_000);
    expect(config.API_GATEWAY_IDENTITY_URL).toBe('http://identity-service:3001');
    expect(config.API_GATEWAY_EVENT_MANAGEMENT_URL).toBe('http://event-management-service:3002');
    expect(config.API_GATEWAY_TICKETING_URL).toBe('http://ticketing-service:3003');
    expect(config.API_GATEWAY_AUDIENCE_URL).toBe('http://audience-service:3004');
    expect(config.API_GATEWAY_NOTIFICATION_URL).toBe('http://notification-service:3005');
    expect(config.CORS_ORIGINS).toEqual([]);
    expect(config.SWAGGER_ENABLED).toBe(true);
  });

  it('defaults SWAGGER_ENABLED to false in production', () => {
    const config = validateEnv({ NODE_ENV: 'production' });
    expect(config.SWAGGER_ENABLED).toBe(false);
  });

  it('rejects invalid port, timeout, URL, embedded credentials, and boolean values', () => {
    expect(() => validateEnv({ API_GATEWAY_PORT: '70000' })).toThrow(/API_GATEWAY_PORT/);
    expect(() => validateEnv({ API_GATEWAY_TIMEOUT_MS: '0' })).toThrow(/API_GATEWAY_TIMEOUT_MS/);
    expect(() => validateEnv({ API_GATEWAY_IDENTITY_URL: 'ftp://bad' })).toThrow(
      /API_GATEWAY_IDENTITY_URL/,
    );
    expect(() =>
      validateEnv({ API_GATEWAY_TICKETING_URL: 'http://user:pass@ticketing-service:3003' }),
    ).toThrow(/embedded credentials/);
    expect(() => validateEnv({ SWAGGER_ENABLED: 'maybe' })).toThrow(/SWAGGER_ENABLED/);
  });
});

describe('CORS configuration', () => {
  it('strips wildcard origins so credentials are never paired with *', () => {
    expect(parseCorsOrigins('https://app.example.com, *, http://localhost:5173 ')).toEqual([
      'https://app.example.com',
      'http://localhost:5173',
    ]);
    expect(parseCorsOrigins('*')).toEqual([]);

    const optsWildcard = buildGatewayCorsOptions(['*']);
    expect(optsWildcard.origin).toBe(false);
    expect(optsWildcard.credentials).toBe(false);
  });

  it('enables credentials only for explicit origins and excludes x-internal-service-key', () => {
    const opts = buildGatewayCorsOptions(['https://app.example.com']);
    expect(opts.origin).toEqual(['https://app.example.com']);
    expect(opts.credentials).toBe(true);
    expect(GATEWAY_CORS_ALLOWED_HEADERS).toContain('Authorization');
    expect(GATEWAY_CORS_ALLOWED_HEADERS).toContain('x-mock-payment-outcome');
    expect(GATEWAY_CORS_ALLOWED_HEADERS).toContain('x-request-id');
    expect(GATEWAY_CORS_ALLOWED_HEADERS as readonly string[]).not.toContain(
      'x-internal-service-key',
    );
    expect(GATEWAY_CORS_EXPOSED_HEADERS).toContain('x-request-id');
  });
});

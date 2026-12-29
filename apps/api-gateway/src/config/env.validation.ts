import type { GatewayServiceId } from '../routing/route.types.js';

export const GATEWAY_CONFIG = Symbol('GATEWAY_CONFIG');

export interface GatewayEnvConfig {
  NODE_ENV: 'development' | 'production' | 'test';
  API_GATEWAY_PORT: number;
  API_GATEWAY_TIMEOUT_MS: number;
  API_GATEWAY_IDENTITY_URL: string;
  API_GATEWAY_EVENT_MANAGEMENT_URL: string;
  API_GATEWAY_TICKETING_URL: string;
  API_GATEWAY_AUDIENCE_URL: string;
  API_GATEWAY_NOTIFICATION_URL: string;
  CORS_ORIGINS: string[];
  SWAGGER_ENABLED: boolean;
}

export const DEFAULT_UPSTREAM_URLS: Record<GatewayServiceId, string> = {
  identity: 'http://identity-service:3001',
  'event-management': 'http://event-management-service:3002',
  ticketing: 'http://ticketing-service:3003',
  audience: 'http://audience-service:3004',
  notification: 'http://notification-service:3005',
};

function parsePositiveInt(raw: unknown, fallback: number, name: string): number {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer.`);
  }
  return parsed;
}

function parseBooleanStrict(raw: unknown, fallback: boolean, name: string): boolean {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  throw new Error(
    `Environment variable ${name} must be a boolean ("true", "false", "1", or "0").`,
  );
}

function parseHttpUrl(raw: unknown, fallback: string, name: string): string {
  const value =
    raw === undefined || raw === null || String(raw).trim() === ''
      ? fallback
      : String(raw).trim();

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Environment variable ${name} must be a valid http:// or https:// URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Environment variable ${name} must be a valid http:// or https:// URL.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error(`Environment variable ${name} must not contain embedded credentials.`);
  }

  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

/**
 * Parses CORS_ORIGINS consistently with existing microservices.
 * Explicitly strips wildcard '*' so credentials are never combined with wildcard origins.
 */
export function parseCorsOrigins(raw: unknown): string[] {
  const corsRaw = typeof raw === 'string' ? raw.trim() : '';
  if (!corsRaw) {
    return [];
  }
  return corsRaw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== '*');
}

export function validateEnv(rawEnv: Record<string, unknown>): GatewayEnvConfig {
  const errors: string[] = [];

  const nodeEnvRaw =
    rawEnv.NODE_ENV === undefined ||
    rawEnv.NODE_ENV === null ||
    String(rawEnv.NODE_ENV).trim() === ''
      ? 'development'
      : String(rawEnv.NODE_ENV).trim().toLowerCase();

  let nodeEnv: GatewayEnvConfig['NODE_ENV'] = 'development';
  if (nodeEnvRaw === 'development' || nodeEnvRaw === 'production' || nodeEnvRaw === 'test') {
    nodeEnv = nodeEnvRaw;
  } else {
    errors.push(
      `NODE_ENV must be one of "development", "production", or "test" (received "${String(rawEnv.NODE_ENV).trim()}").`,
    );
  }

  let port = 3000;
  try {
    port = parsePositiveInt(rawEnv.API_GATEWAY_PORT, 3000, 'API_GATEWAY_PORT');
    if (port > 65535) {
      errors.push('API_GATEWAY_PORT must be between 1 and 65535.');
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let timeoutMs = 10_000;
  try {
    timeoutMs = parsePositiveInt(
      rawEnv.API_GATEWAY_TIMEOUT_MS,
      10_000,
      'API_GATEWAY_TIMEOUT_MS',
    );
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let identityUrl = DEFAULT_UPSTREAM_URLS.identity;
  try {
    identityUrl = parseHttpUrl(
      rawEnv.API_GATEWAY_IDENTITY_URL,
      DEFAULT_UPSTREAM_URLS.identity,
      'API_GATEWAY_IDENTITY_URL',
    );
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let eventManagementUrl = DEFAULT_UPSTREAM_URLS['event-management'];
  try {
    eventManagementUrl = parseHttpUrl(
      rawEnv.API_GATEWAY_EVENT_MANAGEMENT_URL,
      DEFAULT_UPSTREAM_URLS['event-management'],
      'API_GATEWAY_EVENT_MANAGEMENT_URL',
    );
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let ticketingUrl = DEFAULT_UPSTREAM_URLS.ticketing;
  try {
    ticketingUrl = parseHttpUrl(
      rawEnv.API_GATEWAY_TICKETING_URL,
      DEFAULT_UPSTREAM_URLS.ticketing,
      'API_GATEWAY_TICKETING_URL',
    );
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let audienceUrl = DEFAULT_UPSTREAM_URLS.audience;
  try {
    audienceUrl = parseHttpUrl(
      rawEnv.API_GATEWAY_AUDIENCE_URL,
      DEFAULT_UPSTREAM_URLS.audience,
      'API_GATEWAY_AUDIENCE_URL',
    );
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let notificationUrl = DEFAULT_UPSTREAM_URLS.notification;
  try {
    notificationUrl = parseHttpUrl(
      rawEnv.API_GATEWAY_NOTIFICATION_URL,
      DEFAULT_UPSTREAM_URLS.notification,
      'API_GATEWAY_NOTIFICATION_URL',
    );
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let swaggerEnabled = nodeEnv !== 'production';
  try {
    swaggerEnabled = parseBooleanStrict(
      rawEnv.SWAGGER_ENABLED,
      nodeEnv !== 'production',
      'SWAGGER_ENABLED',
    );
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n- ${errors.join('\n- ')}`);
  }

  return {
    NODE_ENV: nodeEnv,
    API_GATEWAY_PORT: port,
    API_GATEWAY_TIMEOUT_MS: timeoutMs,
    API_GATEWAY_IDENTITY_URL: identityUrl,
    API_GATEWAY_EVENT_MANAGEMENT_URL: eventManagementUrl,
    API_GATEWAY_TICKETING_URL: ticketingUrl,
    API_GATEWAY_AUDIENCE_URL: audienceUrl,
    API_GATEWAY_NOTIFICATION_URL: notificationUrl,
    CORS_ORIGINS: parseCorsOrigins(rawEnv.CORS_ORIGINS),
    SWAGGER_ENABLED: swaggerEnabled,
  };
}

export function getUpstreamUrlMap(
  config: GatewayEnvConfig,
): Record<GatewayServiceId, string> {
  return {
    identity: config.API_GATEWAY_IDENTITY_URL,
    'event-management': config.API_GATEWAY_EVENT_MANAGEMENT_URL,
    ticketing: config.API_GATEWAY_TICKETING_URL,
    audience: config.API_GATEWAY_AUDIENCE_URL,
    notification: config.API_GATEWAY_NOTIFICATION_URL,
  };
}

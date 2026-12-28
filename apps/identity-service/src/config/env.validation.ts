import { randomBytes } from 'node:crypto';

export interface AppEnvConfig {
  NODE_ENV: 'development' | 'production' | 'test';
  IDENTITY_PORT: number;
  IDENTITY_DATABASE_URL: string;
  JWT_SECRET: string;
  JWT_ACCESS_EXPIRES_MINUTES: number;
  INTERNAL_SERVICE_KEY: string;
  DEFAULT_SUBSCRIPTION_DAYS: number;
  SUBSCRIPTION_EXPIRATION_CRON: string;
  CORS_ORIGINS: string[];
  SWAGGER_ENABLED: boolean;
  AUTH_THROTTLE_TTL_MS: number;
  AUTH_THROTTLE_LIMIT: number;
}

const WEAK_PLACEHOLDER_PATTERNS = [
  'change_me',
  'changeme',
  'your_secret',
  'default',
  'secret',
  'password',
  '123456',
];

function isWeakSecret(secret: string): boolean {
  const trimmed = secret.trim();
  if (trimmed.length < 32) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return WEAK_PLACEHOLDER_PATTERNS.some((p) => lower === p || lower.startsWith('change_me'));
}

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
  throw new Error(`Environment variable ${name} must be a boolean (true/false/1/0).`);
}

/**
 * Resolves IDENTITY_DATABASE_URL directly or constructs it safely using URL-encoded
 * POSTGRES_* components so special characters in credentials cannot break the URI.
 */
export function resolveIdentityDatabaseUrl(rawEnv: Record<string, unknown>): string {
  const explicit =
    typeof rawEnv.IDENTITY_DATABASE_URL === 'string'
      ? rawEnv.IDENTITY_DATABASE_URL.trim()
      : '';
  if (explicit.length > 0) {
    return explicit;
  }

  const host =
    typeof rawEnv.POSTGRES_HOST === 'string' ? rawEnv.POSTGRES_HOST.trim() : '';
  const user =
    typeof rawEnv.POSTGRES_USER === 'string' ? rawEnv.POSTGRES_USER.trim() : '';
  const password =
    typeof rawEnv.POSTGRES_PASSWORD === 'string' ? rawEnv.POSTGRES_PASSWORD : '';
  const dbName =
    typeof rawEnv.POSTGRES_DB === 'string' ? rawEnv.POSTGRES_DB.trim() : '';
  const portRaw =
    typeof rawEnv.POSTGRES_PORT === 'string' || typeof rawEnv.POSTGRES_PORT === 'number'
      ? String(rawEnv.POSTGRES_PORT).trim()
      : '5432';

  if (host && user && password && dbName) {
    const port = parsePositiveInt(portRaw, 5432, 'POSTGRES_PORT');
    if (port > 65535) {
      throw new Error('Environment variable POSTGRES_PORT must be between 1 and 65535.');
    }
    return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(dbName)}?schema=public`;
  }

  return '';
}

function isValidPostgresUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === 'postgresql:' || parsed.protocol === 'postgres:') &&
    parsed.pathname.length > 1
  );
}

export function validateEnv(rawEnv: Record<string, unknown>): AppEnvConfig {
  const errors: string[] = [];

  const nodeEnvRaw = String(rawEnv.NODE_ENV ?? 'development').trim().toLowerCase();
  const nodeEnv: AppEnvConfig['NODE_ENV'] =
    nodeEnvRaw === 'production'
      ? 'production'
      : nodeEnvRaw === 'test'
        ? 'test'
        : 'development';

  const dbUrl = resolveIdentityDatabaseUrl(rawEnv);
  if (!dbUrl) {
    if (nodeEnv === 'production') {
      errors.push(
        'IDENTITY_DATABASE_URL (or POSTGRES_HOST, POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB) is required.',
      );
    } else {
      console.warn(
        '[identity-service] IDENTITY_DATABASE_URL not set — running in offline database mode.',
      );
    }
  } else if (!isValidPostgresUrl(dbUrl)) {
    errors.push('IDENTITY_DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  let jwtSecret = typeof rawEnv.JWT_SECRET === 'string' ? rawEnv.JWT_SECRET.trim() : '';
  if (!jwtSecret) {
    if (nodeEnv === 'production') {
      errors.push('JWT_SECRET is required.');
    } else {
      jwtSecret = randomBytes(32).toString('hex');
      console.warn(
        '[identity-service] JWT_SECRET not set — generated an ephemeral development secret.',
      );
    }
  } else if (nodeEnv === 'production' && isWeakSecret(jwtSecret)) {
    errors.push('JWT_SECRET must be at least 32 characters and not a placeholder in production.');
  } else if (jwtSecret.length < 16) {
    errors.push('JWT_SECRET must be at least 16 characters long.');
  }

  let internalServiceKey = typeof rawEnv.INTERNAL_SERVICE_KEY === 'string'
    ? rawEnv.INTERNAL_SERVICE_KEY.trim()
    : '';
  if (!internalServiceKey) {
    if (nodeEnv === 'production') {
      errors.push('INTERNAL_SERVICE_KEY is required.');
    } else {
      internalServiceKey = randomBytes(32).toString('hex');
      console.warn(
        '[identity-service] INTERNAL_SERVICE_KEY not set — generated an ephemeral development key.',
      );
    }
  } else if (nodeEnv === 'production' && isWeakSecret(internalServiceKey)) {
    errors.push('INTERNAL_SERVICE_KEY must be at least 32 characters and not a placeholder in production.');
  } else if (internalServiceKey.length < 16) {
    errors.push('INTERNAL_SERVICE_KEY must be at least 16 characters long.');
  }

  const hasExplicitPort =
    rawEnv.PORT !== undefined && rawEnv.PORT !== null && String(rawEnv.PORT).trim() !== '';
  const portVarName = hasExplicitPort ? 'PORT' : 'IDENTITY_PORT';
  const port = parsePositiveInt(
    hasExplicitPort ? rawEnv.PORT : rawEnv.IDENTITY_PORT,
    3000,
    portVarName,
  );
  if (port > 65535) {
    errors.push(`${portVarName} must be between 1 and 65535.`);
  }

  const jwtAccessExpiresMinutes = parsePositiveInt(
    rawEnv.JWT_ACCESS_EXPIRES_MINUTES,
    60,
    'JWT_ACCESS_EXPIRES_MINUTES',
  );
  const defaultSubscriptionDays = parsePositiveInt(
    rawEnv.DEFAULT_SUBSCRIPTION_DAYS,
    30,
    'DEFAULT_SUBSCRIPTION_DAYS',
  );
  const authThrottleTtlMs = parsePositiveInt(
    rawEnv.AUTH_THROTTLE_TTL_MS,
    60_000,
    'AUTH_THROTTLE_TTL_MS',
  );
  const authThrottleLimit = parsePositiveInt(
    rawEnv.AUTH_THROTTLE_LIMIT,
    10,
    'AUTH_THROTTLE_LIMIT',
  );

  const corsRaw = typeof rawEnv.CORS_ORIGINS === 'string' ? rawEnv.CORS_ORIGINS.trim() : '';
  const corsOrigins = corsRaw
    ? corsRaw.split(',').map((origin) => origin.trim()).filter((origin) => origin.length > 0 && origin !== '*')
    : [];

  const swaggerEnabled = parseBooleanStrict(
    rawEnv.SWAGGER_ENABLED,
    nodeEnv !== 'production',
    'SWAGGER_ENABLED',
  );
  const subscriptionExpirationCron =
    typeof rawEnv.SUBSCRIPTION_EXPIRATION_CRON === 'string' && rawEnv.SUBSCRIPTION_EXPIRATION_CRON.trim()
      ? rawEnv.SUBSCRIPTION_EXPIRATION_CRON.trim()
      : '* * * * *';

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n- ${errors.join('\n- ')}`);
  }

  return {
    NODE_ENV: nodeEnv,
    IDENTITY_PORT: port,
    IDENTITY_DATABASE_URL: dbUrl,
    JWT_SECRET: jwtSecret,
    JWT_ACCESS_EXPIRES_MINUTES: jwtAccessExpiresMinutes,
    INTERNAL_SERVICE_KEY: internalServiceKey,
    DEFAULT_SUBSCRIPTION_DAYS: defaultSubscriptionDays,
    SUBSCRIPTION_EXPIRATION_CRON: subscriptionExpirationCron,
    CORS_ORIGINS: corsOrigins,
    SWAGGER_ENABLED: swaggerEnabled,
    AUTH_THROTTLE_TTL_MS: authThrottleTtlMs,
    AUTH_THROTTLE_LIMIT: authThrottleLimit,
  };
}

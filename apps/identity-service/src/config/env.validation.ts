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

function parseBoolean(raw: unknown, fallback: boolean): boolean {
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
  return fallback;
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

  const dbUrl = typeof rawEnv.IDENTITY_DATABASE_URL === 'string'
    ? rawEnv.IDENTITY_DATABASE_URL.trim()
    : '';
  if (!dbUrl) {
    errors.push('IDENTITY_DATABASE_URL is required.');
  } else if (!dbUrl.startsWith('postgresql://') && !dbUrl.startsWith('postgres://')) {
    errors.push('IDENTITY_DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  const jwtSecret = typeof rawEnv.JWT_SECRET === 'string' ? rawEnv.JWT_SECRET.trim() : '';
  if (!jwtSecret) {
    errors.push('JWT_SECRET is required.');
  } else if (nodeEnv === 'production' && isWeakSecret(jwtSecret)) {
    errors.push('JWT_SECRET must be at least 32 characters and not a placeholder in production.');
  } else if (jwtSecret.length < 16) {
    errors.push('JWT_SECRET must be at least 16 characters long.');
  }

  const internalServiceKey = typeof rawEnv.INTERNAL_SERVICE_KEY === 'string'
    ? rawEnv.INTERNAL_SERVICE_KEY.trim()
    : '';
  if (!internalServiceKey) {
    errors.push('INTERNAL_SERVICE_KEY is required.');
  } else if (nodeEnv === 'production' && isWeakSecret(internalServiceKey)) {
    errors.push('INTERNAL_SERVICE_KEY must be at least 32 characters and not a placeholder in production.');
  } else if (internalServiceKey.length < 16) {
    errors.push('INTERNAL_SERVICE_KEY must be at least 16 characters long.');
  }

  const port = parsePositiveInt(rawEnv.IDENTITY_PORT, 3001, 'IDENTITY_PORT');
  if (port > 65535) {
    errors.push('IDENTITY_PORT must be between 1 and 65535.');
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

  const swaggerEnabled = parseBoolean(rawEnv.SWAGGER_ENABLED, nodeEnv !== 'production');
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

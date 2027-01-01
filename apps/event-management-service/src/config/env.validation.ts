export interface AppEnvConfig {
  NODE_ENV: 'development' | 'production' | 'test';
  EVENT_MANAGEMENT_PORT: number;
  EVENT_DATABASE_URL: string;
  JWT_SECRET: string;
  INTERNAL_SERVICE_KEY: string;
  IDENTITY_SERVICE_URL: string;
  TICKETING_SERVICE_URL: string;
  SERVICE_HTTP_TIMEOUT_MS: number;
  CORS_ORIGINS: string[];
  SWAGGER_ENABLED: boolean;
  EVENT_POSTERS_DIR: string;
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
  return WEAK_PLACEHOLDER_PATTERNS.some((pattern) => lower.includes(pattern));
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
  throw new Error(
    `Environment variable ${name} must be a boolean ("true", "false", "1", or "0").`,
  );
}

function parseHttpUrl(raw: string, name: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  // Strip trailing slash for consistent path joining
  return raw.replace(/\/+$/, '');
}

/**
 * Resolves EVENT_DATABASE_URL directly or constructs it safely using URL-encoded
 * EVENT_POSTGRES_* components so special characters in passwords cannot break the URI.
 */
export function resolveEventDatabaseUrl(rawEnv: Record<string, unknown>): string {
  const explicit =
    typeof rawEnv.EVENT_DATABASE_URL === 'string'
      ? rawEnv.EVENT_DATABASE_URL.trim()
      : '';
  if (explicit.length > 0) {
    return explicit;
  }

  const host =
    typeof rawEnv.EVENT_POSTGRES_HOST === 'string'
      ? rawEnv.EVENT_POSTGRES_HOST.trim()
      : '';
  const user =
    typeof rawEnv.EVENT_POSTGRES_USER === 'string'
      ? rawEnv.EVENT_POSTGRES_USER.trim()
      : '';
  const password =
    typeof rawEnv.EVENT_POSTGRES_PASSWORD === 'string'
      ? rawEnv.EVENT_POSTGRES_PASSWORD
      : '';
  const dbName =
    typeof rawEnv.EVENT_POSTGRES_DB === 'string'
      ? rawEnv.EVENT_POSTGRES_DB.trim()
      : '';
  const portRaw =
    typeof rawEnv.EVENT_POSTGRES_PORT === 'string' || typeof rawEnv.EVENT_POSTGRES_PORT === 'number'
      ? String(rawEnv.EVENT_POSTGRES_PORT).trim()
      : '5432';

  if (host && user && password && dbName) {
    const port = parsePositiveInt(portRaw, 5432, 'EVENT_POSTGRES_PORT');
    if (port > 65535) {
      throw new Error('Environment variable EVENT_POSTGRES_PORT must be between 1 and 65535.');
    }
    const encodedUser = encodeURIComponent(user);
    const encodedPassword = encodeURIComponent(password);
    const encodedDb = encodeURIComponent(dbName);
    return `postgresql://${encodedUser}:${encodedPassword}@${host}:${port}/${encodedDb}?schema=public`;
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

  const nodeEnvRaw =
    rawEnv.NODE_ENV === undefined || rawEnv.NODE_ENV === null || String(rawEnv.NODE_ENV).trim() === ''
      ? 'development'
      : String(rawEnv.NODE_ENV).trim().toLowerCase();
  let nodeEnv: AppEnvConfig['NODE_ENV'] = 'development';
  if (nodeEnvRaw === 'development' || nodeEnvRaw === 'production' || nodeEnvRaw === 'test') {
    nodeEnv = nodeEnvRaw;
  } else {
    errors.push(
      `NODE_ENV must be one of "development", "production", or "test" (received "${String(rawEnv.NODE_ENV).trim()}").`,
    );
  }

  const dbUrl = resolveEventDatabaseUrl(rawEnv);
  if (!dbUrl) {
    errors.push(
      'EVENT_DATABASE_URL (or EVENT_POSTGRES_HOST, EVENT_POSTGRES_USER, EVENT_POSTGRES_PASSWORD, EVENT_POSTGRES_DB) is required.',
    );
  } else if (!isValidPostgresUrl(dbUrl)) {
    errors.push('EVENT_DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  const jwtSecret = typeof rawEnv.JWT_SECRET === 'string' ? rawEnv.JWT_SECRET.trim() : '';
  if (!jwtSecret) {
    errors.push('JWT_SECRET is required (must match Identity service JWT_SECRET).');
  } else if (nodeEnv === 'production' && isWeakSecret(jwtSecret)) {
    errors.push('JWT_SECRET must be at least 32 characters and not contain placeholders in production.');
  } else if (jwtSecret.length < 16) {
    errors.push('JWT_SECRET must be at least 16 characters long.');
  }

  const internalServiceKey =
    typeof rawEnv.INTERNAL_SERVICE_KEY === 'string'
      ? rawEnv.INTERNAL_SERVICE_KEY.trim()
      : '';
  if (!internalServiceKey) {
    errors.push(
      'INTERNAL_SERVICE_KEY is required (must match Identity service INTERNAL_SERVICE_KEY).',
    );
  } else if (nodeEnv === 'production' && isWeakSecret(internalServiceKey)) {
    errors.push(
      'INTERNAL_SERVICE_KEY must be at least 32 characters and not contain placeholders in production.',
    );
  } else if (internalServiceKey.length < 16) {
    errors.push('INTERNAL_SERVICE_KEY must be at least 16 characters long.');
  }

  const identityUrlRaw =
    typeof rawEnv.IDENTITY_SERVICE_URL === 'string'
      ? rawEnv.IDENTITY_SERVICE_URL.trim()
      : '';
  const identityServiceUrl = identityUrlRaw
    ? parseHttpUrl(identityUrlRaw, 'IDENTITY_SERVICE_URL')
    : null;
  if (!identityUrlRaw) {
    errors.push('IDENTITY_SERVICE_URL is required.');
  } else if (!identityServiceUrl) {
    errors.push('IDENTITY_SERVICE_URL must be a valid http:// or https:// URL.');
  }

  const ticketingUrlRaw =
    typeof rawEnv.TICKETING_SERVICE_URL === 'string'
      ? rawEnv.TICKETING_SERVICE_URL.trim()
      : '';
  const ticketingServiceUrl = ticketingUrlRaw
    ? parseHttpUrl(ticketingUrlRaw, 'TICKETING_SERVICE_URL')
    : null;
  if (!ticketingUrlRaw) {
    errors.push('TICKETING_SERVICE_URL is required.');
  } else if (!ticketingServiceUrl) {
    errors.push('TICKETING_SERVICE_URL must be a valid http:// or https:// URL.');
  }

  const port = parsePositiveInt(
    rawEnv.EVENT_MANAGEMENT_PORT,
    3002,
    'EVENT_MANAGEMENT_PORT',
  );
  if (port > 65535) {
    errors.push('EVENT_MANAGEMENT_PORT must be between 1 and 65535.');
  }

  const serviceHttpTimeoutMs = parsePositiveInt(
    rawEnv.SERVICE_HTTP_TIMEOUT_MS,
    5_000,
    'SERVICE_HTTP_TIMEOUT_MS',
  );

  const corsRaw = typeof rawEnv.CORS_ORIGINS === 'string' ? rawEnv.CORS_ORIGINS.trim() : '';
  const corsOrigins = corsRaw
    ? corsRaw
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0 && origin !== '*')
    : [];

  const swaggerEnabled = parseBooleanStrict(
    rawEnv.SWAGGER_ENABLED,
    nodeEnv !== 'production',
    'SWAGGER_ENABLED',
  );

  const eventPostersDir =
    typeof rawEnv.EVENT_POSTERS_DIR === 'string' && rawEnv.EVENT_POSTERS_DIR.trim().length > 0
      ? rawEnv.EVENT_POSTERS_DIR.trim()
      : '/app/storage/event-posters';

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n- ${errors.join('\n- ')}`);
  }

  return {
    NODE_ENV: nodeEnv,
    EVENT_MANAGEMENT_PORT: port,
    EVENT_DATABASE_URL: dbUrl,
    JWT_SECRET: jwtSecret,
    INTERNAL_SERVICE_KEY: internalServiceKey,
    IDENTITY_SERVICE_URL: identityServiceUrl!,
    TICKETING_SERVICE_URL: ticketingServiceUrl!,
    SERVICE_HTTP_TIMEOUT_MS: serviceHttpTimeoutMs,
    CORS_ORIGINS: corsOrigins,
    SWAGGER_ENABLED: swaggerEnabled,
    EVENT_POSTERS_DIR: eventPostersDir,
  };
}

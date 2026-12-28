export interface AppEnvConfig {
  NODE_ENV: 'development' | 'production' | 'test';
  AUDIENCE_PORT: number;
  AUDIENCE_DATABASE_URL: string;
  JWT_SECRET: string;
  INTERNAL_SERVICE_KEY: string;
  IDENTITY_SERVICE_URL: string;
  EVENT_MANAGEMENT_SERVICE_URL: string;
  TICKETING_SERVICE_URL: string;
  SERVICE_HTTP_TIMEOUT_MS: number;
  RABBITMQ_URL: string;
  CORS_ORIGINS: string[];
  SWAGGER_ENABLED: boolean;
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

function parseHttpUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  return raw.replace(/\/+$/, '');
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

function isValidAmqpUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'amqp:' || parsed.protocol === 'amqps:';
}

export function resolveAudienceDatabaseUrl(rawEnv: Record<string, unknown>): string {
  const explicit =
    typeof rawEnv.AUDIENCE_DATABASE_URL === 'string'
      ? rawEnv.AUDIENCE_DATABASE_URL.trim()
      : '';
  if (explicit.length > 0) {
    return explicit;
  }

  const host =
    typeof rawEnv.AUDIENCE_POSTGRES_HOST === 'string'
      ? rawEnv.AUDIENCE_POSTGRES_HOST.trim()
      : '';
  const user =
    typeof rawEnv.AUDIENCE_POSTGRES_USER === 'string'
      ? rawEnv.AUDIENCE_POSTGRES_USER.trim()
      : '';
  const password =
    typeof rawEnv.AUDIENCE_POSTGRES_PASSWORD === 'string'
      ? rawEnv.AUDIENCE_POSTGRES_PASSWORD
      : '';
  const dbName =
    typeof rawEnv.AUDIENCE_POSTGRES_DB === 'string'
      ? rawEnv.AUDIENCE_POSTGRES_DB.trim()
      : '';
  const portRaw =
    typeof rawEnv.AUDIENCE_POSTGRES_PORT === 'string' ||
    typeof rawEnv.AUDIENCE_POSTGRES_PORT === 'number'
      ? String(rawEnv.AUDIENCE_POSTGRES_PORT).trim()
      : '5432';

  if (host && user && password && dbName) {
    const port = parsePositiveInt(portRaw, 5432, 'AUDIENCE_POSTGRES_PORT');
    if (port > 65535) {
      throw new Error('Environment variable AUDIENCE_POSTGRES_PORT must be between 1 and 65535.');
    }
    return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(dbName)}?schema=public`;
  }

  return '';
}

export function resolveRabbitMqUrl(rawEnv: Record<string, unknown>): string {
  const explicit =
    typeof rawEnv.RABBITMQ_URL === 'string' ? rawEnv.RABBITMQ_URL.trim() : '';
  if (explicit.length > 0) {
    return explicit;
  }

  const host =
    typeof rawEnv.RABBITMQ_HOST === 'string' ? rawEnv.RABBITMQ_HOST.trim() : '';
  const user =
    typeof rawEnv.RABBITMQ_DEFAULT_USER === 'string'
      ? rawEnv.RABBITMQ_DEFAULT_USER.trim()
      : '';
  const password =
    typeof rawEnv.RABBITMQ_DEFAULT_PASS === 'string'
      ? rawEnv.RABBITMQ_DEFAULT_PASS
      : '';
  const portRaw =
    typeof rawEnv.RABBITMQ_PORT === 'string' || typeof rawEnv.RABBITMQ_PORT === 'number'
      ? String(rawEnv.RABBITMQ_PORT).trim()
      : typeof rawEnv.RABBITMQ_AMQP_PORT === 'string' ||
          typeof rawEnv.RABBITMQ_AMQP_PORT === 'number'
        ? String(rawEnv.RABBITMQ_AMQP_PORT).trim()
        : '5672';
  const vhostRaw =
    typeof rawEnv.RABBITMQ_VHOST === 'string' ? rawEnv.RABBITMQ_VHOST.trim() : '';

  if (host && user && password) {
    const port = parsePositiveInt(portRaw, 5672, 'RABBITMQ_PORT');
    if (port > 65535) {
      throw new Error('Environment variable RABBITMQ_PORT must be between 1 and 65535.');
    }
    const vhostSegment = vhostRaw ? `/${encodeURIComponent(vhostRaw)}` : '';
    return `amqp://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}${vhostSegment}`;
  }

  return '';
}

export function validateEnv(rawEnv: Record<string, unknown>): AppEnvConfig {
  const errors: string[] = [];

  const nodeEnvRaw =
    rawEnv.NODE_ENV === undefined ||
    rawEnv.NODE_ENV === null ||
    String(rawEnv.NODE_ENV).trim() === ''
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

  const dbUrl = resolveAudienceDatabaseUrl(rawEnv);
  if (!dbUrl) {
    errors.push(
      'AUDIENCE_DATABASE_URL (or AUDIENCE_POSTGRES_HOST, AUDIENCE_POSTGRES_USER, AUDIENCE_POSTGRES_PASSWORD, AUDIENCE_POSTGRES_DB) is required.',
    );
  } else if (!isValidPostgresUrl(dbUrl)) {
    errors.push('AUDIENCE_DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  const jwtSecret = typeof rawEnv.JWT_SECRET === 'string' ? rawEnv.JWT_SECRET.trim() : '';
  if (!jwtSecret) {
    errors.push('JWT_SECRET is required (must match Identity service JWT_SECRET).');
  } else if (nodeEnv === 'production' && isWeakSecret(jwtSecret)) {
    errors.push(
      'JWT_SECRET must be at least 32 characters and not contain placeholders in production.',
    );
  } else if (jwtSecret.length < 16) {
    errors.push('JWT_SECRET must be at least 16 characters long.');
  }

  const internalServiceKey =
    typeof rawEnv.INTERNAL_SERVICE_KEY === 'string'
      ? rawEnv.INTERNAL_SERVICE_KEY.trim()
      : '';
  if (!internalServiceKey) {
    errors.push(
      'INTERNAL_SERVICE_KEY is required (must match Identity, Event Management, and Ticketing INTERNAL_SERVICE_KEY).',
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
  const identityServiceUrl = identityUrlRaw ? parseHttpUrl(identityUrlRaw) : null;
  if (!identityUrlRaw) {
    errors.push('IDENTITY_SERVICE_URL is required.');
  } else if (!identityServiceUrl) {
    errors.push('IDENTITY_SERVICE_URL must be a valid http:// or https:// URL.');
  }

  const eventUrlRaw =
    typeof rawEnv.EVENT_MANAGEMENT_SERVICE_URL === 'string'
      ? rawEnv.EVENT_MANAGEMENT_SERVICE_URL.trim()
      : '';
  const eventManagementServiceUrl = eventUrlRaw ? parseHttpUrl(eventUrlRaw) : null;
  if (!eventUrlRaw) {
    errors.push('EVENT_MANAGEMENT_SERVICE_URL is required.');
  } else if (!eventManagementServiceUrl) {
    errors.push('EVENT_MANAGEMENT_SERVICE_URL must be a valid http:// or https:// URL.');
  }

  const ticketingUrlRaw =
    typeof rawEnv.TICKETING_SERVICE_URL === 'string'
      ? rawEnv.TICKETING_SERVICE_URL.trim()
      : '';
  const ticketingServiceUrl = ticketingUrlRaw ? parseHttpUrl(ticketingUrlRaw) : null;
  if (!ticketingUrlRaw) {
    errors.push('TICKETING_SERVICE_URL is required.');
  } else if (!ticketingServiceUrl) {
    errors.push('TICKETING_SERVICE_URL must be a valid http:// or https:// URL.');
  }

  const rabbitMqUrl = resolveRabbitMqUrl(rawEnv);
  if (!rabbitMqUrl) {
    errors.push(
      'RABBITMQ_URL (or RABBITMQ_HOST, RABBITMQ_DEFAULT_USER, RABBITMQ_DEFAULT_PASS) is required.',
    );
  } else if (!isValidAmqpUrl(rabbitMqUrl)) {
    errors.push('RABBITMQ_URL must be a valid amqp:// or amqps:// URL.');
  }

  const port = parsePositiveInt(rawEnv.AUDIENCE_PORT, 3004, 'AUDIENCE_PORT');
  if (port > 65535) {
    errors.push('AUDIENCE_PORT must be between 1 and 65535.');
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

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n- ${errors.join('\n- ')}`);
  }

  return {
    NODE_ENV: nodeEnv,
    AUDIENCE_PORT: port,
    AUDIENCE_DATABASE_URL: dbUrl,
    JWT_SECRET: jwtSecret,
    INTERNAL_SERVICE_KEY: internalServiceKey,
    IDENTITY_SERVICE_URL: identityServiceUrl!,
    EVENT_MANAGEMENT_SERVICE_URL: eventManagementServiceUrl!,
    TICKETING_SERVICE_URL: ticketingServiceUrl!,
    SERVICE_HTTP_TIMEOUT_MS: serviceHttpTimeoutMs,
    RABBITMQ_URL: rabbitMqUrl,
    CORS_ORIGINS: corsOrigins,
    SWAGGER_ENABLED: swaggerEnabled,
  };
}

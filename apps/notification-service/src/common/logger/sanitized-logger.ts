const SENSITIVE_KEY_PATTERN =
  /password|passwordhash|password_hash|secret|authorization|x-internal-service-key|jwt|token|cookie|connectionstring|database_url|rabbitmq_url/i;

const POSTGRES_URL_PATTERN = /postgres(?:ql)?:\/\/[^\s"'`]+/gi;
const AMQP_URL_PATTERN = /amqps?:\/\/[^\s"'`]+/gi;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi;

export function redactSensitiveText(input: string): string {
  return input
    .replace(POSTGRES_URL_PATTERN, 'postgresql://[REDACTED]')
    .replace(AMQP_URL_PATTERN, 'amqp://[REDACTED]')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]');
}

export function redactSensitiveObject(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return redactSensitiveText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveObject(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveObject(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

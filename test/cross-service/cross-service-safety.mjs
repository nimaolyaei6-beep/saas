import { createRequire } from 'node:module';

export const TEST_DB_NAME_PATTERN = /^[a-z0-9][a-z0-9_]*_test$/;
const FORBIDDEN_DB_TOKENS = ['prod', 'production', 'staging', 'stage', 'live', 'primary', 'main'];

export function assertValidTestDatabaseName(dbName, label) {
  if (typeof dbName !== 'string' || dbName.trim().length === 0) {
    throw new Error(`[SAFETY REFUSAL] ${label} database name is missing.`);
  }
  const normalized = dbName.trim();
  if (normalized !== normalized.toLowerCase()) {
    throw new Error(
      `[SAFETY REFUSAL] ${label} database name "${normalized}" must be lowercase and end with "_test".`,
    );
  }
  if (!TEST_DB_NAME_PATTERN.test(normalized)) {
    throw new Error(
      `[SAFETY REFUSAL] ${label} database name "${normalized}" does not match required dedicated test naming convention (*_test).`,
    );
  }
  const parts = normalized.split('_');
  if (parts.some((token) => FORBIDDEN_DB_TOKENS.includes(token))) {
    throw new Error(
      `[SAFETY REFUSAL] ${label} database name "${normalized}" contains a production-like token and is refused.`,
    );
  }
  return normalized;
}

export function parseAndValidateTestDatabaseUrl(rawUrl, envVarName) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error(`[SAFETY REFUSAL] Required environment variable ${envVarName} is missing.`);
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`[SAFETY REFUSAL] ${envVarName} is malformed.`);
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`[SAFETY REFUSAL] ${envVarName} must use postgresql:// or postgres:// protocol.`);
  }

  if (!parsed.hostname) {
    throw new Error(`[SAFETY REFUSAL] ${envVarName} must specify a hostname.`);
  }

  const rawPath = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (!rawPath || rawPath.includes('/')) {
    throw new Error(`[SAFETY REFUSAL] ${envVarName} must specify a single unambiguous database name.`);
  }

  const dbName = assertValidTestDatabaseName(rawPath, envVarName);
  return {
    url: rawUrl.trim(),
    host: parsed.hostname,
    port: parsed.port || '5432',
    dbName,
  };
}

export function parseAndValidateHttpUrl(rawUrl, envVarName) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error(`[SAFETY REFUSAL] Required environment variable ${envVarName} is missing.`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`[SAFETY REFUSAL] ${envVarName} is malformed.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`[SAFETY REFUSAL] ${envVarName} must use http:// or https:// protocol.`);
  }
  return rawUrl.trim().replace(/\/+$/, '');
}

export function validateCrossServiceTestConfig(env = process.env) {
  if (env.RUN_CROSS_SERVICE_INTEGRATION !== 'true') {
    throw new Error(
      '[SAFETY REFUSAL] RUN_CROSS_SERVICE_INTEGRATION must be explicitly set to "true".',
    );
  }

  const nodeEnv = String(env.NODE_ENV ?? '').trim().toLowerCase();
  if (nodeEnv === 'production' || nodeEnv === 'prod') {
    throw new Error(
      `[SAFETY REFUSAL] Refusing to run cross-service integration tests with NODE_ENV="${env.NODE_ENV}".`,
    );
  }

  const internalKey = typeof env.INTERNAL_SERVICE_KEY === 'string' ? env.INTERNAL_SERVICE_KEY.trim() : '';
  if (internalKey.length < 16) {
    throw new Error('[SAFETY REFUSAL] INTERNAL_SERVICE_KEY (>= 16 chars) is required.');
  }

  const serviceUrls = {
    identity: parseAndValidateHttpUrl(env.IDENTITY_SERVICE_URL, 'IDENTITY_SERVICE_URL'),
    event: parseAndValidateHttpUrl(env.EVENT_MANAGEMENT_SERVICE_URL, 'EVENT_MANAGEMENT_SERVICE_URL'),
    ticketing: parseAndValidateHttpUrl(env.TICKETING_SERVICE_URL, 'TICKETING_SERVICE_URL'),
  };

  // Never fall back to development *_DATABASE_URL variables.
  const databases = {
    identity: parseAndValidateTestDatabaseUrl(env.IDENTITY_TEST_DATABASE_URL, 'IDENTITY_TEST_DATABASE_URL'),
    event: parseAndValidateTestDatabaseUrl(env.EVENT_TEST_DATABASE_URL, 'EVENT_TEST_DATABASE_URL'),
    ticketing: parseAndValidateTestDatabaseUrl(env.TICKETING_TEST_DATABASE_URL, 'TICKETING_TEST_DATABASE_URL'),
  };

  const uniqueNames = new Set([
    databases.identity.dbName,
    databases.event.dbName,
    databases.ticketing.dbName,
  ]);
  if (uniqueNames.size !== 3) {
    throw new Error(
      '[SAFETY REFUSAL] All three services must target distinct dedicated *_test databases.',
    );
  }

  return {
    nodeEnv: nodeEnv || '(unset)',
    internalKey,
    serviceUrls,
    databases,
  };
}

async function loadPgClient() {
  const require = createRequire(import.meta.url);
  let pgMod;
  try {
    pgMod = require('pg');
  } catch {
    pgMod = require('../../apps/identity-service/node_modules/pg');
  }
  return pgMod.Client;
}

async function queryCurrentDatabaseIdentityDefault(connectionString) {
  const Client = await loadPgClient();
  const client = new Client({ connectionString, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    const result = await client.query('SELECT current_database()::text AS db_name');
    const dbName = result.rows[0]?.db_name ?? null;
    let clusterId = null;
    try {
      const clusterRes = await client.query(
        'SELECT system_identifier::text AS system_identifier FROM pg_control_system()',
      );
      clusterId = clusterRes.rows[0]?.system_identifier ?? null;
    } catch {
      clusterId = null;
    }
    return { dbName, clusterId };
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function fetchHealthDefault(serviceUrl) {
  const response = await fetch(`${serviceUrl}/health`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, ok: response.ok, body };
}

/**
 * Fail-closed verification executed BEFORE any state-changing HTTP request.
 * Verifies:
 * 1. Explicit opt-in + non-production NODE_ENV + explicit URLs + distinct *_test DB names.
 * 2. Actual PostgreSQL database names via SELECT current_database() (and cluster
 *    system_identifier via pg_control_system() when permitted).
 * 3. Running services' /health endpoints report database="up" AND matching databaseName
 *    (and matching databaseClusterId when readable; services must be started with
 *    NODE_ENV=test so /health exposes test identity metadata).
 */
export async function verifyCrossServiceSafety(env = process.env, deps = {}) {
  const config = validateCrossServiceTestConfig(env);
  const queryDbIdentity = deps.queryCurrentDatabaseIdentity;
  const queryDbName = deps.queryCurrentDatabaseName;
  const fetchHealth = deps.fetchHealth ?? fetchHealthDefault;
  const log = deps.log ?? console.log;

  const entries = [
    { key: 'identity', label: 'Identity Service', url: config.serviceUrls.identity, db: config.databases.identity },
    { key: 'event', label: 'Event Management Service', url: config.serviceUrls.event, db: config.databases.event },
    { key: 'ticketing', label: 'Ticketing Service', url: config.serviceUrls.ticketing, db: config.databases.ticketing },
  ];

  const verified = {};

  for (const entry of entries) {
    let actualDbName;
    let actualClusterId = null;
    if (queryDbIdentity) {
      const identity = await queryDbIdentity(entry.db.url);
      actualDbName = identity?.dbName ?? null;
      actualClusterId = identity?.clusterId ?? null;
    } else if (queryDbName) {
      actualDbName = await queryDbName(entry.db.url);
    } else {
      const identity = await queryCurrentDatabaseIdentityDefault(entry.db.url);
      actualDbName = identity.dbName;
      actualClusterId = identity.clusterId;
    }

    assertValidTestDatabaseName(actualDbName, `${entry.label} actual DB`);
    if (actualDbName !== entry.db.dbName) {
      throw new Error(
        `[SAFETY REFUSAL] ${entry.label} connected DB "${actualDbName}" does not match configured test DB "${entry.db.dbName}".`,
      );
    }

    const health = await fetchHealth(entry.url);
    if (!health.ok || health.body?.database !== 'up') {
      throw new Error(
        `[SAFETY REFUSAL] ${entry.label} /health check failed (HTTP ${health.status}, database=${health.body?.database ?? 'unknown'}).`,
      );
    }

    const serviceReportedDb = health.body?.databaseName;
    if (typeof serviceReportedDb !== 'string' || serviceReportedDb.length === 0) {
      throw new Error(
        `[SAFETY REFUSAL] ${entry.label} /health did not expose databaseName. Start all services with NODE_ENV=test so actual database identity can be verified before running state-changing tests.`,
      );
    }

    assertValidTestDatabaseName(serviceReportedDb, `${entry.label} /health databaseName`);
    if (serviceReportedDb !== actualDbName) {
      throw new Error(
        `[SAFETY REFUSAL] ${entry.label} is connected to "${serviceReportedDb}", which does not match verified test DB "${actualDbName}".`,
      );
    }

    const serviceReportedClusterId =
      typeof health.body?.databaseClusterId === 'string' &&
      health.body.databaseClusterId.length > 0
        ? health.body.databaseClusterId
        : null;

    if (actualClusterId && serviceReportedClusterId && actualClusterId !== serviceReportedClusterId) {
      throw new Error(
        `[SAFETY REFUSAL] ${entry.label} databaseClusterId "${serviceReportedClusterId}" does not match verified test DB cluster "${actualClusterId}" (same database name on a different PostgreSQL cluster).`,
      );
    }

    verified[entry.key] = {
      url: entry.url,
      databaseName: serviceReportedDb,
      clusterId: actualClusterId && serviceReportedClusterId ? serviceReportedClusterId : null,
      clusterVerified: Boolean(actualClusterId && serviceReportedClusterId),
    };
  }

  log('[cross-service-test] Verified isolated test environment:');
  log(`  NODE_ENV: ${config.nodeEnv}`);
  log(`  Identity: ${verified.identity.url} -> ${verified.identity.databaseName} (clusterVerified=${verified.identity.clusterVerified})`);
  log(`  Event:    ${verified.event.url} -> ${verified.event.databaseName} (clusterVerified=${verified.event.clusterVerified})`);
  log(`  Ticketing:${verified.ticketing.url} -> ${verified.ticketing.databaseName} (clusterVerified=${verified.ticketing.clusterVerified})`);

  return { config, verified };
}

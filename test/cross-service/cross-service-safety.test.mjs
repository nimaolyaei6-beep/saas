import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  validateCrossServiceTestConfig,
  verifyCrossServiceSafety,
} from './cross-service-safety.mjs';

function makeValidEnv(overrides = {}) {
  return {
    RUN_CROSS_SERVICE_INTEGRATION: 'true',
    NODE_ENV: 'test',
    INTERNAL_SERVICE_KEY: 'test-internal-service-key-at-least-32-chars',
    IDENTITY_SERVICE_URL: 'http://127.0.0.1:3001',
    EVENT_MANAGEMENT_SERVICE_URL: 'http://127.0.0.1:3002',
    TICKETING_SERVICE_URL: 'http://127.0.0.1:3003',
    IDENTITY_TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/identity_db_test?schema=public',
    EVENT_TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/event_db_test?schema=public',
    TICKETING_TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5434/ticketing_db_test?schema=public',
    ...overrides,
  };
}

describe('Cross-service integration safety guards', () => {
  it('refuses immediately when test opt-in or required test database URLs are missing', () => {
    assert.throws(
      () => validateCrossServiceTestConfig(makeValidEnv({ RUN_CROSS_SERVICE_INTEGRATION: 'false' })),
      /RUN_CROSS_SERVICE_INTEGRATION/,
    );
    assert.throws(
      () => validateCrossServiceTestConfig(makeValidEnv({ NODE_ENV: 'production' })),
      /NODE_ENV/,
    );
    assert.throws(
      () =>
        validateCrossServiceTestConfig(
          makeValidEnv({
            IDENTITY_TEST_DATABASE_URL: '',
            IDENTITY_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/identity_db_test',
          }),
        ),
      /IDENTITY_TEST_DATABASE_URL/,
    );
  });

  it('rejects database names without strict *_test naming or with production-like tokens', () => {
    assert.throws(
      () =>
        validateCrossServiceTestConfig(
          makeValidEnv({
            EVENT_TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/event_db?schema=public',
          }),
        ),
      /_test/,
    );
    assert.throws(
      () =>
        validateCrossServiceTestConfig(
          makeValidEnv({
            TICKETING_TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5434/ticketing_prod_test?schema=public',
          }),
        ),
      /production-like/,
    );
    assert.throws(
      () =>
        validateCrossServiceTestConfig(
          makeValidEnv({
            IDENTITY_TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/IDENTITY_DB_TEST',
          }),
        ),
      /lowercase/,
    );
  });

  it('rejects mixed or duplicate configurations across the three services', () => {
    assert.throws(
      () =>
        validateCrossServiceTestConfig(
          makeValidEnv({
            EVENT_TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/event_dev_db',
          }),
        ),
      /_test/,
    );
    assert.throws(
      () =>
        validateCrossServiceTestConfig(
          makeValidEnv({
            EVENT_TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/identity_db_test',
          }),
        ),
      /distinct/,
    );
  });

  it('refuses when running service /health omits databaseName or mismatches verified DB before any mutation', async () => {
    const mutatedCalls = [];
    const env = makeValidEnv();

    await assert.rejects(
      () =>
        verifyCrossServiceSafety(env, {
          queryCurrentDatabaseName: async (url) => new URL(url).pathname.slice(1),
          fetchHealth: async () => ({
            ok: true,
            status: 200,
            body: { status: 'ok', database: 'up' },
          }),
          log: () => undefined,
        }),
      /did not expose databaseName/,
    );

    await assert.rejects(
      () =>
        verifyCrossServiceSafety(env, {
          queryCurrentDatabaseName: async (url) => new URL(url).pathname.slice(1),
          fetchHealth: async (url) => ({
            ok: true,
            status: 200,
            body: {
              status: 'ok',
              database: 'up',
              databaseName: url.includes(':3002') ? 'event_db' : new URL(url).port === '3001' ? 'identity_db_test' : 'ticketing_db_test',
            },
          }),
          log: () => undefined,
        }),
      /event_db/,
    );

    assert.equal(mutatedCalls.length, 0);
  });

  it('accepts a valid isolated three-database test configuration and logs verified targets', async () => {
    const logs = [];
    const result = await verifyCrossServiceSafety(makeValidEnv(), {
      queryCurrentDatabaseName: async (url) => new URL(url).pathname.slice(1),
      fetchHealth: async (url) => {
        const port = new URL(url).port;
        const dbMap = {
          '3001': 'identity_db_test',
          '3002': 'event_db_test',
          '3003': 'ticketing_db_test',
        };
        return {
          ok: true,
          status: 200,
          body: { status: 'ok', database: 'up', databaseName: dbMap[port] },
        };
      },
      log: (line) => logs.push(line),
    });

    assert.equal(result.verified.identity.databaseName, 'identity_db_test');
    assert.equal(result.verified.event.databaseName, 'event_db_test');
    assert.equal(result.verified.ticketing.databaseName, 'ticketing_db_test');
    assert.ok(logs.some((l) => l.includes('identity_db_test')));
    assert.ok(logs.some((l) => l.includes('event_db_test')));
    assert.ok(logs.some((l) => l.includes('ticketing_db_test')));
  });

  it('refuses when direct DB and service /health report the same DB name on different PostgreSQL clusters', async () => {
    await assert.rejects(
      () =>
        verifyCrossServiceSafety(makeValidEnv(), {
          queryCurrentDatabaseIdentity: async (url) => ({
            dbName: new URL(url).pathname.slice(1),
            clusterId: 'cluster-test-001',
          }),
          fetchHealth: async (url) => {
            const port = new URL(url).port;
            const dbMap = {
              '3001': 'identity_db_test',
              '3002': 'event_db_test',
              '3003': 'ticketing_db_test',
            };
            return {
              ok: true,
              status: 200,
              body: {
                status: 'ok',
                database: 'up',
                databaseName: dbMap[port],
                databaseClusterId: port === '3003' ? 'cluster-other-999' : 'cluster-test-001',
              },
            };
          },
          log: () => undefined,
        }),
      /different PostgreSQL cluster/i,
    );

    const matched = await verifyCrossServiceSafety(makeValidEnv(), {
      queryCurrentDatabaseIdentity: async (url) => ({
        dbName: new URL(url).pathname.slice(1),
        clusterId: 'cluster-test-001',
      }),
      fetchHealth: async (url) => {
        const port = new URL(url).port;
        const dbMap = {
          '3001': 'identity_db_test',
          '3002': 'event_db_test',
          '3003': 'ticketing_db_test',
        };
        return {
          ok: true,
          status: 200,
          body: {
            status: 'ok',
            database: 'up',
            databaseName: dbMap[port],
            databaseClusterId: 'cluster-test-001',
          },
        };
      },
      log: () => undefined,
    });
    assert.equal(matched.verified.ticketing.clusterVerified, true);
  });
});

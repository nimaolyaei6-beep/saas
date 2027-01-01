import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from '../../generated/prisma/client.js';

const TEST_DB_SUFFIX = '_test';

const TEST_DB_GUIDANCE =
  'Configure TICKETING_DATABASE_URL to point to a dedicated empty test database whose name ends with "_test" (for example: postgresql://ticketing_app:PASSWORD@localhost:5434/ticketing_db_test?schema=public).';

/**
 * Validates that a PostgreSQL connection URL explicitly targets a dedicated test
 * database whose name ends with "_test". Returns the validated database name.
 */
export function assertSafeTicketingTestDatabaseUrl(
  connectionString: string | undefined,
): string {
  if (typeof connectionString !== 'string' || connectionString.trim().length === 0) {
    throw new Error(
      `Refusing destructive test database operation: TICKETING_DATABASE_URL is not set. ${TEST_DB_GUIDANCE}`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(connectionString.trim());
  } catch {
    throw new Error(
      `Refusing destructive test database operation: TICKETING_DATABASE_URL is not a valid URL. ${TEST_DB_GUIDANCE}`,
    );
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(
      `Refusing destructive test database operation: unsupported protocol "${parsed.protocol}". ${TEST_DB_GUIDANCE}`,
    );
  }

  const rawPath = parsed.pathname.startsWith('/')
    ? parsed.pathname.slice(1)
    : parsed.pathname;
  let databaseName: string;
  try {
    databaseName = decodeURIComponent(rawPath);
  } catch {
    throw new Error(
      `Refusing destructive test database operation: database name in TICKETING_DATABASE_URL could not be decoded. ${TEST_DB_GUIDANCE}`,
    );
  }

  if (
    databaseName.length === 0 ||
    databaseName.includes('/') ||
    databaseName === TEST_DB_SUFFIX ||
    !databaseName.endsWith(TEST_DB_SUFFIX)
  ) {
    throw new Error(
      `Refusing destructive test database operation on database "${databaseName || '(empty)'}": database name must end with "${TEST_DB_SUFFIX}". ${TEST_DB_GUIDANCE}`,
    );
  }

  return databaseName;
}

export function createTicketingTestPrismaClient(): {
  prisma: PrismaClient;
  pool: pg.Pool;
} {
  const connectionString = process.env.TICKETING_DATABASE_URL;
  assertSafeTicketingTestDatabaseUrl(connectionString);
  const pool = new pg.Pool({ connectionString });
  const adapter = new PrismaPg({ connectionString });
  const prisma = new PrismaClient({ adapter });
  return { prisma, pool };
}

export async function resetTicketingDatabase(
  prisma: PrismaClient,
  connectionString: string | undefined = process.env.TICKETING_DATABASE_URL,
): Promise<void> {
  const expectedDatabaseName = assertSafeTicketingTestDatabaseUrl(connectionString);

  const rows = await prisma.$queryRawUnsafe<Array<{ db_name: string }>>(
    'SELECT current_database() AS db_name',
  );
  const actualDatabaseName = rows?.[0]?.db_name;

  if (
    typeof actualDatabaseName !== 'string' ||
    actualDatabaseName.length === 0 ||
    actualDatabaseName === TEST_DB_SUFFIX ||
    !actualDatabaseName.endsWith(TEST_DB_SUFFIX)
  ) {
    throw new Error(
      `Refusing destructive TRUNCATE: connected database "${actualDatabaseName || '(unknown)'}" does not end with "${TEST_DB_SUFFIX}". ${TEST_DB_GUIDANCE}`,
    );
  }

  if (actualDatabaseName !== expectedDatabaseName) {
    throw new Error(
      `Refusing destructive TRUNCATE: connected database "${actualDatabaseName}" does not match TICKETING_DATABASE_URL database "${expectedDatabaseName}". ${TEST_DB_GUIDANCE}`,
    );
  }

  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE order_items, payments, session_seats, session_reservation_controls, orders RESTART IDENTITY CASCADE;',
  );
}

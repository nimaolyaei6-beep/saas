import { jest } from '@jest/globals';
import type { PrismaClient } from '../../generated/prisma/client.js';
import {
  assertSafeTicketingTestDatabaseUrl,
  resetTicketingDatabase,
} from '../helpers/test-db.js';

describe('ticketing test-db safety guard', () => {
  it('accepts dedicated *_test PostgreSQL URLs and decodes database name', () => {
    expect(
      assertSafeTicketingTestDatabaseUrl(
        'postgresql://ticketing_app:pw@localhost:5434/ticketing_db_test?schema=public',
      ),
    ).toBe('ticketing_db_test');
  });

  it('refuses missing, malformed, non-postgres, empty, or non-_test URLs', () => {
    expect(() => assertSafeTicketingTestDatabaseUrl(undefined)).toThrow(/not set/);
    expect(() => assertSafeTicketingTestDatabaseUrl('not-a-url')).toThrow(/not a valid URL/);
    expect(() => assertSafeTicketingTestDatabaseUrl('mysql://u:p@host/db_test')).toThrow(
      /unsupported protocol/,
    );
    expect(() =>
      assertSafeTicketingTestDatabaseUrl('postgresql://u:p@localhost:5434/ticketing_db'),
    ).toThrow(/must end with "_test"/);
    expect(() =>
      assertSafeTicketingTestDatabaseUrl('postgresql://u:p@localhost:5434/_test'),
    ).toThrow(/must end with "_test"/);
    expect(() =>
      assertSafeTicketingTestDatabaseUrl('postgresql://u:p@localhost:5434/a/b_test'),
    ).toThrow(/must end with "_test"/);
  });

  it('verifies live current_database() matches decoded URL before TRUNCATE', async () => {
    const url = 'postgresql://u:p@localhost:5434/ticketing_db_test';
    const mismatchPrisma = {
      $queryRawUnsafe: jest.fn(async () => [{ db_name: 'ticketing_db' }]),
      $executeRawUnsafe: jest.fn(),
    } as unknown as PrismaClient;

    await expect(resetTicketingDatabase(mismatchPrisma, url)).rejects.toThrow(
      /does not end with "_test"/,
    );
    expect(mismatchPrisma.$executeRawUnsafe).not.toHaveBeenCalled();

    const otherTestPrisma = {
      $queryRawUnsafe: jest.fn(async () => [{ db_name: 'other_test' }]),
      $executeRawUnsafe: jest.fn(),
    } as unknown as PrismaClient;

    await expect(resetTicketingDatabase(otherTestPrisma, url)).rejects.toThrow(
      /does not match TICKETING_DATABASE_URL/,
    );
    expect(otherTestPrisma.$executeRawUnsafe).not.toHaveBeenCalled();

    const safePrisma = {
      $queryRawUnsafe: jest.fn(async () => [{ db_name: 'ticketing_db_test' }]),
      $executeRawUnsafe: jest.fn(async () => 0),
    } as unknown as PrismaClient;

    await resetTicketingDatabase(safePrisma, url);
    expect(safePrisma.$executeRawUnsafe).toHaveBeenCalledWith(
      'TRUNCATE TABLE order_items, payments, session_seats, session_reservation_controls, orders RESTART IDENTITY CASCADE;',
    );
  });
});

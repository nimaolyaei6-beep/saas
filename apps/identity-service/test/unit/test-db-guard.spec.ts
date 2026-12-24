import { jest } from '@jest/globals';
import type { PrismaClient } from '../../generated/prisma/client.js';
import {
  assertSafeTestDatabaseUrl,
  resetIdentityDatabase,
} from '../helpers/test-db.js';

describe('test database safety guard (DEF-05)', () => {
  describe('assertSafeTestDatabaseUrl', () => {
    it('accepts valid PostgreSQL URLs whose database name ends with _test', () => {
      expect(
        assertSafeTestDatabaseUrl(
          'postgresql://identity_app:secret@localhost:5432/identity_db_test?schema=public',
        ),
      ).toBe('identity_db_test');

      expect(
        assertSafeTestDatabaseUrl('postgres://user:pass@127.0.0.1:5432/app_test'),
      ).toBe('app_test');
    });

    it('rejects missing, empty, or malformed URLs', () => {
      expect(() => assertSafeTestDatabaseUrl(undefined)).toThrow(/IDENTITY_DATABASE_URL is not set/);
      expect(() => assertSafeTestDatabaseUrl('   ')).toThrow(/IDENTITY_DATABASE_URL is not set/);
      expect(() => assertSafeTestDatabaseUrl('not-a-url')).toThrow(/not a valid URL/);
    });

    it('rejects non-PostgreSQL protocols', () => {
      expect(() =>
        assertSafeTestDatabaseUrl('mysql://user:pass@localhost:3306/identity_db_test'),
      ).toThrow(/unsupported protocol/);
    });

    it('rejects non-_test database names and ambiguous paths', () => {
      const rejectedUrls = [
        'postgresql://identity_app:secret@localhost:5432/identity_db?schema=public',
        'postgresql://identity_app:secret@localhost:5432/identity_db_test2',
        'postgresql://identity_app:secret@localhost:5432/identity_db_testing',
        'postgresql://identity_app:secret@localhost:5432/identity_test_prod',
        'postgresql://identity_app:secret@localhost:5432/identity_db_TEST',
        'postgresql://identity_app:secret@localhost:5432/_test',
        'postgresql://identity_app:secret@localhost:5432/',
        'postgresql://identity_app:secret@localhost:5432/identity_db_test/extra',
      ];

      for (const url of rejectedUrls) {
        expect(() => assertSafeTestDatabaseUrl(url)).toThrow(/must end with "_test"/);
      }
    });
  });

  describe('resetIdentityDatabase', () => {
    const makeMockPrisma = (currentDatabase?: string) => ({
      $queryRawUnsafe: jest.fn(async () =>
        currentDatabase === undefined ? [] : [{ db_name: currentDatabase }],
      ),
      $executeRawUnsafe: jest.fn(async () => 0),
    });

    it('refuses before issuing any SQL when URL points to a non-_test database', async () => {
      const mockPrisma = makeMockPrisma('identity_db');

      await expect(
        resetIdentityDatabase(
          mockPrisma as unknown as PrismaClient,
          'postgresql://identity_app:secret@localhost:5432/identity_db?schema=public',
        ),
      ).rejects.toThrow(/must end with "_test"/);

      expect(mockPrisma.$queryRawUnsafe).not.toHaveBeenCalled();
      expect(mockPrisma.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('refuses before TRUNCATE when connected database does not end with _test', async () => {
      const mockPrisma = makeMockPrisma('identity_db');

      await expect(
        resetIdentityDatabase(
          mockPrisma as unknown as PrismaClient,
          'postgresql://identity_app:secret@localhost:5432/identity_db_test?schema=public',
        ),
      ).rejects.toThrow(/does not end with "_test"/);

      expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
      expect(mockPrisma.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('refuses before TRUNCATE when connected database differs from URL database', async () => {
      const mockPrisma = makeMockPrisma('other_db_test');

      await expect(
        resetIdentityDatabase(
          mockPrisma as unknown as PrismaClient,
          'postgresql://identity_app:secret@localhost:5432/identity_db_test?schema=public',
        ),
      ).rejects.toThrow(/does not match IDENTITY_DATABASE_URL database/);

      expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
      expect(mockPrisma.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('executes TRUNCATE only when both URL and connected database match a _test name', async () => {
      const mockPrisma = makeMockPrisma('identity_db_test');

      await resetIdentityDatabase(
        mockPrisma as unknown as PrismaClient,
        'postgresql://identity_app:secret@localhost:5432/identity_db_test?schema=public',
      );

      expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
      expect(mockPrisma.$executeRawUnsafe).toHaveBeenCalledWith(
        'TRUNCATE TABLE subscriptions, tenant_members, tenants, plans, users RESTART IDENTITY CASCADE;',
      );
    });
  });
});

import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from '../../generated/prisma/client.js';

export function createTestPrismaClient(): { prisma: PrismaClient; pool: pg.Pool } {
  const connectionString = process.env.IDENTITY_DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      'IDENTITY_DATABASE_URL must be set to run PostgreSQL integration/E2E tests.',
    );
  }
  const pool = new pg.Pool({ connectionString });
  const adapter = new PrismaPg({ connectionString });
  const prisma = new PrismaClient({ adapter });
  return { prisma, pool };
}

export async function resetIdentityDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE subscriptions, tenant_members, tenants, plans, users RESTART IDENTITY CASCADE;',
  );
}

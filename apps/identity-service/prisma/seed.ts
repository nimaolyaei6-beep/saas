import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import {
  PlanStatus,
  Prisma,
  PrismaClient,
  SystemRole,
  UserStatus,
} from '../generated/prisma/client.js';
import { normalizePhone } from '../src/common/utils/normalizers.js';

interface SeedPlanEnvSpec {
  name: string;
  priceVar: string;
  maxActiveEventsVar: string;
  maxCampaignsVar: string;
}

const PLAN_SPECS: SeedPlanEnvSpec[] = [
  {
    name: 'Basic',
    priceVar: 'SEED_PLAN_BASIC_PRICE',
    maxActiveEventsVar: 'SEED_PLAN_BASIC_MAX_ACTIVE_EVENTS',
    maxCampaignsVar: 'SEED_PLAN_BASIC_MAX_CAMPAIGNS_PER_MONTH',
  },
  {
    name: 'Professional',
    priceVar: 'SEED_PLAN_PRO_PRICE',
    maxActiveEventsVar: 'SEED_PLAN_PRO_MAX_ACTIVE_EVENTS',
    maxCampaignsVar: 'SEED_PLAN_PRO_MAX_CAMPAIGNS_PER_MONTH',
  },
  {
    name: 'Enterprise',
    priceVar: 'SEED_PLAN_ENTERPRISE_PRICE',
    maxActiveEventsVar: 'SEED_PLAN_ENTERPRISE_MAX_ACTIVE_EVENTS',
    maxCampaignsVar: 'SEED_PLAN_ENTERPRISE_MAX_CAMPAIGNS_PER_MONTH',
  },
];

function parseNonNegativeNumber(raw: string | undefined): number | null {
  if (!raw || raw.trim() === '') return null;
  const val = Number(raw.trim());
  if (!Number.isFinite(val) || val < 0) return null;
  return val;
}

function parseNonNegativeInt(raw: string | undefined): number | null {
  if (!raw || raw.trim() === '') return null;
  const val = Number(raw.trim());
  if (!Number.isInteger(val) || val < 0) return null;
  return val;
}

async function seedPlatformAdmin(prisma: PrismaClient): Promise<void> {
  const name = process.env.PLATFORM_ADMIN_NAME?.trim();
  const rawPhone = process.env.PLATFORM_ADMIN_PHONE?.trim();
  const password = process.env.PLATFORM_ADMIN_PASSWORD;

  if (!name || !rawPhone || !password) {
    console.log(
      '[seed] Skipping PLATFORM_ADMIN creation: PLATFORM_ADMIN_NAME, PLATFORM_ADMIN_PHONE, or PLATFORM_ADMIN_PASSWORD is not configured.',
    );
    return;
  }

  if (password.length < 12) {
    console.log(
      '[seed] Skipping PLATFORM_ADMIN creation: PLATFORM_ADMIN_PASSWORD must be at least 12 characters.',
    );
    return;
  }

  const phone = normalizePhone(rawPhone);
  const existing = await prisma.user.findUnique({
    where: { phone },
    select: { id: true, systemRole: true },
  });

  if (existing) {
    // Idempotent: never overwrite an existing administrator password during repeated seed runs.
    console.log('[seed] PLATFORM_ADMIN user with configured phone already exists; skipping password update.');
    return;
  }

  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });

  await prisma.user.create({
    data: {
      fullName: name,
      phone,
      email: null,
      passwordHash,
      systemRole: SystemRole.PLATFORM_ADMIN,
      status: UserStatus.ACTIVE,
    },
  });

  console.log('[seed] Created PLATFORM_ADMIN account successfully.');
}

async function seedPlans(prisma: PrismaClient): Promise<void> {
  for (const spec of PLAN_SPECS) {
    const price = parseNonNegativeNumber(process.env[spec.priceVar]);
    const maxActiveEvents = parseNonNegativeInt(process.env[spec.maxActiveEventsVar]);
    const maxCampaignsPerMonth = parseNonNegativeInt(process.env[spec.maxCampaignsVar]);

    if (price === null || maxActiveEvents === null || maxCampaignsPerMonth === null) {
      console.log(
        `[seed] Skipping plan "${spec.name}": missing or invalid ENV configuration (${spec.priceVar}, ${spec.maxActiveEventsVar}, ${spec.maxCampaignsVar}).`,
      );
      continue;
    }

    const existing = await prisma.plan.findUnique({
      where: { name: spec.name },
      select: { id: true },
    });

    if (existing) {
      console.log(`[seed] Plan "${spec.name}" already exists; skipping.`);
      continue;
    }

    await prisma.plan.create({
      data: {
        name: spec.name,
        price: new Prisma.Decimal(price),
        maxActiveEvents,
        maxCampaignsPerMonth,
        status: PlanStatus.ACTIVE,
      },
    });

    console.log(`[seed] Created plan "${spec.name}".`);
  }
}

async function main(): Promise<void> {
  const connectionString = process.env.IDENTITY_DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error('IDENTITY_DATABASE_URL is required to run seed.');
  }

  const adapter = new PrismaPg({ connectionString });
  const prisma = new PrismaClient({ adapter });

  try {
    await prisma.$connect();
    await seedPlatformAdmin(prisma);
    await seedPlans(prisma);
    console.log('[seed] Seed process completed.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    `[seed] Failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
  );
  process.exit(1);
});

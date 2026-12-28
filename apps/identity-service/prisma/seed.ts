import 'dotenv/config';
import { pathToFileURL } from 'node:url';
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
import { resolveIdentityDatabaseUrl } from '../src/config/env.validation.js';

interface SeedPlanEnvSpec {
  name: string;
  required: boolean;
  priceVar: string;
  maxActiveEventsVar: string;
  maxCampaignsVar: string;
}

export interface ValidatedSeedPlan {
  name: string;
  price: number;
  maxActiveEvents: number;
  maxCampaignsPerMonth: number;
}

export interface ValidatedSeedConfig {
  databaseUrl: string;
  admin: {
    fullName: string;
    phone: string;
    password: string;
  };
  plans: ValidatedSeedPlan[];
}

const PLAN_SPECS: SeedPlanEnvSpec[] = [
  {
    name: 'Basic',
    required: true,
    priceVar: 'SEED_PLAN_BASIC_PRICE',
    maxActiveEventsVar: 'SEED_PLAN_BASIC_MAX_ACTIVE_EVENTS',
    maxCampaignsVar: 'SEED_PLAN_BASIC_MAX_CAMPAIGNS_PER_MONTH',
  },
  {
    name: 'Professional',
    required: false,
    priceVar: 'SEED_PLAN_PRO_PRICE',
    maxActiveEventsVar: 'SEED_PLAN_PRO_MAX_ACTIVE_EVENTS',
    maxCampaignsVar: 'SEED_PLAN_PRO_MAX_CAMPAIGNS_PER_MONTH',
  },
  {
    name: 'Enterprise',
    required: false,
    priceVar: 'SEED_PLAN_ENTERPRISE_PRICE',
    maxActiveEventsVar: 'SEED_PLAN_ENTERPRISE_MAX_ACTIVE_EVENTS',
    maxCampaignsVar: 'SEED_PLAN_ENTERPRISE_MAX_CAMPAIGNS_PER_MONTH',
  },
];

function parseNonNegativeNumber(raw: string | undefined, varName: string): number {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    throw new Error(`${varName} is required and must be a non-negative number.`);
  }
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`${varName} must be a finite non-negative number.`);
  }
  return val;
}

function parseNonNegativeInt(raw: string | undefined, varName: string): number {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    throw new Error(`${varName} is required and must be a non-negative integer.`);
  }
  const val = Number(trimmed);
  if (!Number.isInteger(val) || val < 0) {
    throw new Error(`${varName} must be a non-negative integer.`);
  }
  return val;
}

/**
 * Validates all required seed configuration up front and fails loudly on missing,
 * invalid, or partially configured environment variables. Never prints secrets.
 */
export function validateSeedEnv(
  env: Record<string, string | undefined> = process.env,
): ValidatedSeedConfig {
  const databaseUrl = resolveIdentityDatabaseUrl(env);
  if (!databaseUrl) {
    throw new Error(
      'IDENTITY_DATABASE_URL (or POSTGRES_HOST, POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB) is required to run seed.',
    );
  }

  const fullName = env.PLATFORM_ADMIN_NAME?.trim() ?? '';
  const rawPhone = env.PLATFORM_ADMIN_PHONE?.trim() ?? '';
  const password = env.PLATFORM_ADMIN_PASSWORD ?? '';

  if (!fullName) {
    throw new Error('PLATFORM_ADMIN_NAME is required to run seed.');
  }
  if (!rawPhone) {
    throw new Error('PLATFORM_ADMIN_PHONE is required to run seed.');
  }
  if (!password) {
    throw new Error('PLATFORM_ADMIN_PASSWORD is required to run seed.');
  }
  if (password.length < 12) {
    throw new Error('PLATFORM_ADMIN_PASSWORD must be at least 12 characters long.');
  }

  const phone = normalizePhone(rawPhone);
  const plans: ValidatedSeedPlan[] = [];

  for (const spec of PLAN_SPECS) {
    const rawPrice = env[spec.priceVar]?.trim() ?? '';
    const rawEvents = env[spec.maxActiveEventsVar]?.trim() ?? '';
    const rawCampaigns = env[spec.maxCampaignsVar]?.trim() ?? '';
    const anySet = Boolean(rawPrice || rawEvents || rawCampaigns);

    if (!spec.required && !anySet) {
      continue;
    }

    plans.push({
      name: spec.name,
      price: parseNonNegativeNumber(rawPrice, spec.priceVar),
      maxActiveEvents: parseNonNegativeInt(rawEvents, spec.maxActiveEventsVar),
      maxCampaignsPerMonth: parseNonNegativeInt(rawCampaigns, spec.maxCampaignsVar),
    });
  }

  return {
    databaseUrl,
    admin: { fullName, phone, password },
    plans,
  };
}

export async function seedPlatformAdmin(
  prisma: PrismaClient,
  admin: ValidatedSeedConfig['admin'],
): Promise<void> {
  const existing = await prisma.user.findUnique({
    where: { phone: admin.phone },
    select: { id: true, systemRole: true, status: true },
  });

  if (existing) {
    if (existing.systemRole !== SystemRole.PLATFORM_ADMIN) {
      throw new Error(
        `A non-admin user (role="${existing.systemRole}") already exists with the configured PLATFORM_ADMIN_PHONE. Refusing to auto-promote or silently skip; resolve this account conflict deliberately or configure a different phone number.`,
      );
    }
    if (existing.status !== UserStatus.ACTIVE) {
      throw new Error(
        `Existing PLATFORM_ADMIN account with configured phone has status "${existing.status}" (expected "ACTIVE"). Refusing to report seed success; reactivate or replace the administrator account deliberately.`,
      );
    }
    // Idempotent: never overwrite an existing administrator password during repeated seed runs.
    console.log('[seed] Active PLATFORM_ADMIN user with configured phone already exists; skipping password update.');
    return;
  }

  const passwordHash = await argon2.hash(admin.password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });

  await prisma.user.create({
    data: {
      fullName: admin.fullName,
      phone: admin.phone,
      email: null,
      passwordHash,
      systemRole: SystemRole.PLATFORM_ADMIN,
      status: UserStatus.ACTIVE,
    },
  });

  console.log('[seed] Created PLATFORM_ADMIN account successfully.');
}

export async function seedPlans(
  prisma: PrismaClient,
  plans: readonly ValidatedSeedPlan[],
): Promise<void> {
  for (const plan of plans) {
    const existing = await prisma.plan.findUnique({
      where: { name: plan.name },
      select: { id: true, status: true },
    });

    if (existing) {
      if (existing.status !== PlanStatus.ACTIVE) {
        throw new Error(
          `Existing plan "${plan.name}" has status "${existing.status}" (expected "ACTIVE"). Refusing to silently skip or modify existing business configuration; review plan status deliberately.`,
        );
      }
      console.log(`[seed] Active plan "${plan.name}" already exists; skipping.`);
      continue;
    }

    await prisma.plan.create({
      data: {
        name: plan.name,
        price: new Prisma.Decimal(plan.price),
        maxActiveEvents: plan.maxActiveEvents,
        maxCampaignsPerMonth: plan.maxCampaignsPerMonth,
        status: PlanStatus.ACTIVE,
      },
    });

    console.log(`[seed] Created plan "${plan.name}".`);
  }
}

export async function main(): Promise<void> {
  const config = validateSeedEnv(process.env);
  const adapter = new PrismaPg({ connectionString: config.databaseUrl });
  const prisma = new PrismaClient({ adapter });

  try {
    await prisma.$connect();
    await seedPlatformAdmin(prisma, config.admin);
    await seedPlans(prisma, config.plans);
    console.log('[seed] Seed process completed.');
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error: unknown) => {
    console.error(
      `[seed] Failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
    process.exit(1);
  });
}

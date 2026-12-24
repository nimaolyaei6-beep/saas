import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';
import type { AppEnvConfig } from '../config/env.validation.js';

/**
 * Shared singleton PrismaClient instance for the Identity & Tenant Service process.
 * Uses the Prisma 7 PostgreSQL Driver Adapter (@prisma/adapter-pg).
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService<AppEnvConfig, true>) {
    const connectionString = configService.get('IDENTITY_DATABASE_URL', {
      infer: true,
    });
    const adapter = new PrismaPg({ connectionString });
    super({ adapter });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Connected to identity_db via Prisma 7 PostgreSQL adapter.');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Disconnected from identity_db cleanly.');
  }

  async checkReadiness(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}

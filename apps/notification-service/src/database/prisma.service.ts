import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';
import type { AppEnvConfig } from '../config/env.validation.js';

/**
 * Shared singleton PrismaClient instance for the Notification Service process.
 * Connects exclusively to notification_db using the Prisma 7 PostgreSQL driver adapter.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService<AppEnvConfig, true>) {
    const connectionString = configService.get('NOTIFICATION_DATABASE_URL', {
      infer: true,
    });
    const adapter = new PrismaPg({ connectionString });
    super({ adapter });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Connected to notification_db via Prisma 7 PostgreSQL adapter.');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Disconnected from notification_db cleanly.');
  }

  async checkReadiness(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async getDatabaseName(): Promise<string | null> {
    try {
      const rows = await this.$queryRaw<Array<{ current_database: string }>>`
        SELECT current_database()::text AS current_database
      `;
      const name = rows[0]?.current_database;
      return typeof name === 'string' && name.length > 0 ? name : null;
    } catch {
      return null;
    }
  }

  async getDatabaseClusterId(): Promise<string | null> {
    try {
      const rows = await this.$queryRaw<Array<{ system_identifier: string }>>`
        SELECT system_identifier::text AS system_identifier FROM pg_control_system()
      `;
      const id = rows[0]?.system_identifier;
      return typeof id === 'string' && id.length > 0 ? id : null;
    } catch {
      return null;
    }
  }
}

import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';
import type { AppEnvConfig } from '../config/env.validation.js';

const OFFLINE_FALLBACK_URL = 'postgresql://offline:offline@127.0.0.1:5432/offline_mock';

/**
 * Shared singleton PrismaClient instance for the Identity & Tenant Service process.
 * Uses the Prisma 7 PostgreSQL Driver Adapter (@prisma/adapter-pg).
 * Falls back cleanly to offline no-op stubs if PostgreSQL is not configured or unreachable.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  private readonly hasDatabaseUrl: boolean;
  private connected = false;

  constructor(configService: ConfigService<AppEnvConfig, true>) {
    const connectionString = configService.get('IDENTITY_DATABASE_URL', {
      infer: true,
    });
    const adapter = new PrismaPg({
      connectionString: connectionString || OFFLINE_FALLBACK_URL,
    });
    super({ adapter });
    this.hasDatabaseUrl = connectionString.length > 0;
  }

  private activateOfflineMock(reason: string): void {
    this.connected = false;
    this.logger.warn(
      `Database not connected (${reason}) — offline fallback mode active.`,
    );

    const offlineWrite = async (): Promise<never> => {
      throw new ServiceUnavailableException(
        'Database is offline. Connect a PostgreSQL database (IDENTITY_DATABASE_URL) to persist changes.',
      );
    };

    const offlineDelegate = {
      findMany: async () => [],
      findFirst: async () => null,
      findUnique: async () => null,
      count: async () => 0,
      updateMany: async () => ({ count: 0 }),
      deleteMany: async () => ({ count: 0 }),
      create: offlineWrite,
      update: offlineWrite,
      upsert: offlineWrite,
      delete: offlineWrite,
    };

    const models = ['user', 'tenant', 'tenantMember', 'plan', 'subscription'] as const;
    for (const model of models) {
      Object.defineProperty(this, model, {
        configurable: true,
        enumerable: true,
        value: offlineDelegate,
      });
    }

    Object.defineProperty(this, '$transaction', {
      configurable: true,
      enumerable: true,
      value: async (input: unknown) => {
        if (Array.isArray(input)) {
          return Promise.all(input);
        }
        if (typeof input === 'function') {
          return (input as (tx: unknown) => Promise<unknown>)(this);
        }
        return [];
      },
    });
  }

  async onModuleInit(): Promise<void> {
    if (!this.hasDatabaseUrl) {
      this.activateOfflineMock('IDENTITY_DATABASE_URL is not set');
      return;
    }

    try {
      await this.$connect();
      this.connected = true;
      this.logger.log('Connected to identity_db via Prisma 7 PostgreSQL adapter.');
    } catch (error) {
      this.activateOfflineMock(
        error instanceof Error ? error.message : 'connection failed',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.connected) {
      return;
    }
    await this.$disconnect();
    this.connected = false;
    this.logger.log('Disconnected from identity_db cleanly.');
  }

  async checkReadiness(): Promise<boolean> {
    if (!this.connected) {
      return false;
    }
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async getDatabaseName(): Promise<string | null> {
    if (!this.connected) {
      return null;
    }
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
    if (!this.connected) {
      return null;
    }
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

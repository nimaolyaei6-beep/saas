import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LIFECYCLE_RECONCILE_INTERVAL_MS } from '../common/constants/inventory-limits.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { PrismaService } from '../database/prisma.service.js';
import { EventsService } from '../events/events.service.js';
import { SessionsService } from '../sessions/sessions.service.js';

export const RECONCILIATION_BATCH_LIMIT = 25;

export interface ReconciliationSummary {
  eventsAttempted: number;
  eventsReconciled: number;
  eventsFailed: number;
  sessionsAttempted: number;
  sessionsReconciled: number;
  sessionsFailed: number;
}

@Injectable()
export class LifecycleReconciliationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LifecycleReconciliationService.name);
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isShuttingDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventsService: EventsService,
    private readonly sessionsService: SessionsService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
  ) {}

  onModuleInit(): void {
    const nodeEnv = this.configService.get('NODE_ENV', { infer: true });
    if (nodeEnv === 'test') {
      return;
    }

    this.timer = setInterval(() => {
      void this.handleTick();
    }, LIFECYCLE_RECONCILE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    this.isShuttingDown = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async handleTick(): Promise<void> {
    if (this.isShuttingDown || this.isRunning) {
      return;
    }
    this.isRunning = true;
    try {
      const summary = await this.reconcileDueOperations();
      if (
        summary.eventsReconciled > 0 ||
        summary.sessionsReconciled > 0 ||
        summary.eventsFailed > 0 ||
        summary.sessionsFailed > 0
      ) {
        this.logger.log(
          `Lifecycle reconciliation: events(ok=${summary.eventsReconciled}, fail=${summary.eventsFailed}), sessions(ok=${summary.sessionsReconciled}, fail=${summary.sessionsFailed}).`,
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Lifecycle reconciliation tick failed: ${redactSensitiveText(msg)}`,
      );
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Finds durable pending_operation rows on events and sessions whose retry
   * window is due and replays each safely outside open database transactions.
   */
  async reconcileDueOperations(
    limit = RECONCILIATION_BATCH_LIMIT,
  ): Promise<ReconciliationSummary> {
    const summary: ReconciliationSummary = {
      eventsAttempted: 0,
      eventsReconciled: 0,
      eventsFailed: 0,
      sessionsAttempted: 0,
      sessionsReconciled: 0,
      sessionsFailed: 0,
    };

    const now = new Date();
    const dueEvents = await this.prisma.event.findMany({
      where: {
        pendingOperation: { not: null },
        AND: [
          {
            OR: [
              { pendingOperationNextRetryAt: null },
              { pendingOperationNextRetryAt: { lte: now } },
            ],
          },
          {
            OR: [
              { pendingOperationLeaseExpiresAt: null },
              { pendingOperationLeaseExpiresAt: { lte: now } },
            ],
          },
        ],
      },
      select: { id: true },
      orderBy: [{ pendingOperationAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });

    for (const event of dueEvents) {
      summary.eventsAttempted += 1;
      try {
        const reconciled = await this.eventsService.reconcilePendingEvent(event.id);
        if (reconciled) {
          summary.eventsReconciled += 1;
        }
      } catch (error) {
        summary.eventsFailed += 1;
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Pending event ${event.id} reconciliation failed: ${redactSensitiveText(msg)}`,
        );
      }
    }

    const dueSessions = await this.prisma.session.findMany({
      where: {
        pendingOperation: { not: null },
        event: { pendingOperation: null },
        AND: [
          {
            OR: [
              { pendingOperationNextRetryAt: null },
              { pendingOperationNextRetryAt: { lte: now } },
            ],
          },
          {
            OR: [
              { pendingOperationLeaseExpiresAt: null },
              { pendingOperationLeaseExpiresAt: { lte: now } },
            ],
          },
        ],
      },
      select: { id: true },
      orderBy: [{ pendingOperationAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });

    for (const session of dueSessions) {
      summary.sessionsAttempted += 1;
      try {
        const reconciled = await this.sessionsService.reconcilePendingSession(session.id);
        if (reconciled) {
          summary.sessionsReconciled += 1;
        }
      } catch (error) {
        summary.sessionsFailed += 1;
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Pending session ${session.id} reconciliation failed: ${redactSensitiveText(msg)}`,
        );
      }
    }

    return summary;
  }
}

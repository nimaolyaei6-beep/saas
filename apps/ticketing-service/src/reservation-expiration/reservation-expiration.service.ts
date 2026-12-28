import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OrderStatus } from '../../generated/prisma/client.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import { acquireSessionAdvisoryLocks, sortUniqueIds } from '../common/utils/locks.util.js';
import { PrismaService } from '../database/prisma.service.js';
import { expirePendingOrdersTx } from '../session-seats/session-seats.service.js';

export const EXPIRATION_BATCH_LIMIT = 100;

@Injectable()
export class ReservationExpirationService {
  private readonly logger = new Logger(ReservationExpirationService.name);
  private isRunning = false;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Static cron expression — never reads process.env at module-import time.
   */
  @Cron('*/10 * * * * *', { name: 'expire-overdue-orders' })
  async handleCron(): Promise<void> {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    try {
      const result = await this.expireOverdueOrders();
      if (result.expiredOrders > 0) {
        this.logger.log(
          `Expired ${result.expiredOrders} overdue order(s), released ${result.releasedSeats} seat(s).`,
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Reservation expiration tick failed: ${redactSensitiveText(msg)}`,
      );
    } finally {
      this.isRunning = false;
    }
  }

  async expireOverdueOrders(limit = EXPIRATION_BATCH_LIMIT): Promise<{
    expiredOrders: number;
    releasedSeats: number;
    failedPendingPayments: number;
  }> {
    const overdue = await this.prisma.order.findMany({
      where: {
        status: OrderStatus.PENDING_PAYMENT,
        expiresAt: { lte: new Date() },
      },
      select: { id: true, sessionId: true },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });

    if (overdue.length === 0) {
      return { expiredOrders: 0, releasedSeats: 0, failedPendingPayments: 0 };
    }

    const sessionIds = sortUniqueIds(overdue.map((o) => o.sessionId));
    const orderIds = sortUniqueIds(overdue.map((o) => o.id));

    return this.prisma.$transaction(async (tx) => {
      await acquireSessionAdvisoryLocks(tx, sessionIds);

      const [clock] = await tx.$queryRaw<Array<{ db_now: Date }>>`
        SELECT NOW() AS db_now
      `;
      const dbNow = new Date(clock.db_now);

      // Re-confirm under DB clock and session lock before expiring.
      const stillDue = await tx.order.findMany({
        where: {
          id: { in: orderIds },
          status: OrderStatus.PENDING_PAYMENT,
          expiresAt: { lte: dbNow },
        },
        select: { id: true },
      });

      return expirePendingOrdersTx(
        tx,
        stillDue.map((o) => o.id),
        'RESERVATION_EXPIRED',
      );
    });
  }
}

import { HttpStatus, Injectable } from '@nestjs/common';
import { OrderStatus, PaymentStatus, Prisma, SessionSeatStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { acquireSessionAdvisoryLocks, sortUniqueIds } from '../common/utils/locks.util.js';
import { PrismaService } from '../database/prisma.service.js';
import { EventManagementClientService } from '../event-management-client/event-management-client.service.js';
import {
  MAX_TOTAL_SEATS_PER_BATCH,
  type CloseSalesDto,
  type CloseSalesSessionItemDto,
  type RetireInventoryDto,
  type SyncInventoryDto,
} from './dto/session-seat.dto.js';

export interface SyncSessionResult {
  sessionId: string;
  status: 'SYNCED' | 'CLOSED_SKIPPED';
  inserted: number;
  updated: number;
  deleted: number;
  preserved: number;
}

export interface CloseSessionSalesResult {
  sessionIds: string[];
  closedSeatRows: number;
  tombstonesInserted: number;
  expiredOrders: number;
  releasedSeats: number;
  failedPendingPayments: number;
}

export interface SessionInventorySummary {
  sessionId: string;
  totalSeats: number;
  soldSeats: number;
  activeReservedSeats: number;
  availableSeats: number;
}

/**
 * Shared transactional helper that expires specified PENDING_PAYMENT orders,
 * marks any PENDING payments FAILED, and releases their RESERVED seats back
 * to AVAILABLE without altering salesClosed or ever touching SOLD seats.
 */
export async function expirePendingOrdersTx(
  tx: Prisma.TransactionClient,
  candidateOrderIds: readonly string[],
  failureReason: string,
): Promise<{
  expiredOrders: number;
  releasedSeats: number;
  failedPendingPayments: number;
}> {
  const orderedIds = sortUniqueIds(candidateOrderIds);
  if (orderedIds.length === 0) {
    return { expiredOrders: 0, releasedSeats: 0, failedPendingPayments: 0 };
  }

  const lockedOrders = await tx.$queryRaw<
    Array<{ id: string; status: OrderStatus }>
  >(
    Prisma.sql`
      SELECT id, status
      FROM orders
      WHERE id IN (${Prisma.join(orderedIds.map((id) => Prisma.sql`${id}::uuid`))})
      ORDER BY id ASC
      FOR UPDATE
    `,
  );

  const pendingIds = lockedOrders
    .filter((o) => o.status === OrderStatus.PENDING_PAYMENT)
    .map((o) => o.id);

  if (pendingIds.length === 0) {
    return { expiredOrders: 0, releasedSeats: 0, failedPendingPayments: 0 };
  }

  const expiredUpdate = await tx.order.updateMany({
    where: {
      id: { in: pendingIds },
      status: OrderStatus.PENDING_PAYMENT,
    },
    data: {
      status: OrderStatus.EXPIRED,
    },
  });

  const failedPaymentsUpdate = await tx.payment.updateMany({
    where: {
      orderId: { in: pendingIds },
      status: PaymentStatus.PENDING,
    },
    data: {
      status: PaymentStatus.FAILED,
      failureReason,
    },
  });

  const releasedSeatsUpdate = await tx.sessionSeat.updateMany({
    where: {
      reservedOrderId: { in: pendingIds },
      status: SessionSeatStatus.RESERVED,
    },
    data: {
      status: SessionSeatStatus.AVAILABLE,
      reservedOrderId: null,
      reservedUntil: null,
    },
  });

  return {
    expiredOrders: expiredUpdate.count,
    releasedSeats: releasedSeatsUpdate.count,
    failedPendingPayments: failedPaymentsUpdate.count,
  };
}

@Injectable()
export class SessionSeatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventManagementClient: EventManagementClientService,
  ) {}

  async getPublicSessionSeats(sessionId: string) {
    const context = await this.eventManagementClient.getSessionTicketingContext(sessionId);

    if (context.eventStatus !== 'PUBLISHED' || context.sessionStatus !== 'SCHEDULED') {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_FOUND,
        'Session is not available for public viewing',
        HttpStatus.NOT_FOUND,
      );
    }

    const seats = await this.prisma.sessionSeat.findMany({
      where: { sessionId },
      orderBy: [{ rowLabelSnapshot: 'asc' }, { seatNumberSnapshot: 'asc' }],
      select: {
        id: true,
        seatId: true,
        rowLabelSnapshot: true,
        seatNumberSnapshot: true,
        status: true,
        salesClosed: true,
      },
    });

    const salesStarted =
      !context.salesStartAt || Date.parse(context.salesStartAt) <= Date.now();
    const isSalesClosed =
      seats.some((s) => s.salesClosed) ||
      context.eventPendingOperation !== null ||
      context.sessionPendingOperation !== null ||
      context.salesEligible === false ||
      !salesStarted;

    return {
      sessionId: context.sessionId,
      eventId: context.eventId,
      tenantId: context.tenantId,
      eventTitle: context.eventTitle,
      eventCategory: context.eventCategory,
      ticketPrice: context.ticketPrice,
      salesStartAt: context.salesStartAt ?? null,
      venueId: context.venueId,
      venueName: context.venueName,
      venueCity: context.venueCity ?? null,
      timeSlotId: context.timeSlotId,
      slotDate: context.slotDate,
      startTime: context.startTime,
      endTime: context.endTime,
      salesOpen: !isSalesClosed && seats.length > 0,
      seats: seats.map((seat) => ({
        sessionSeatId: seat.id,
        seatId: seat.seatId,
        rowLabel: seat.rowLabelSnapshot,
        seatNumber: seat.seatNumberSnapshot,
        status: seat.status,
      })),
    };
  }

  /**
   * Idempotently syncs seat inventory snapshots for one or more sessions.
   * Never calls Event Management back. Never reopens a session that has any
   * row marked salesClosed = true. Preserves RESERVED/SOLD rows and any row
   * referenced by historical order_items.
   */
  async syncInventory(dto: SyncInventoryDto): Promise<{ sessions: SyncSessionResult[] }> {
    const totalSeats = dto.sessions.reduce((sum, item) => sum + item.seats.length, 0);
    if (totalSeats > MAX_TOTAL_SEATS_PER_BATCH) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        `Inventory sync batch contains ${totalSeats} total seats, exceeding the maximum of ${MAX_TOTAL_SEATS_PER_BATCH} seats per request`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const sessionIds = sortUniqueIds(dto.sessions.map((s) => s.sessionId));
    const sessionsById = new Map(dto.sessions.map((s) => [s.sessionId, s]));

    return this.prisma.$transaction(
      async (tx) => {
        await acquireSessionAdvisoryLocks(tx, sessionIds);

        const results: SyncSessionResult[] = [];

        for (const sessionId of sessionIds) {
          const item = sessionsById.get(sessionId)!;
          const existing = await tx.sessionSeat.findMany({
            where: { sessionId },
            select: {
              id: true,
              seatId: true,
              rowLabelSnapshot: true,
              seatNumberSnapshot: true,
              status: true,
              salesClosed: true,
              _count: {
                select: {
                  orderItems: true,
                },
              },
            },
          });

          if (existing.some((row) => row.salesClosed)) {
            results.push({
              sessionId,
              status: 'CLOSED_SKIPPED',
              inserted: 0,
              updated: 0,
              deleted: 0,
              preserved: existing.length,
            });
            continue;
          }

          const existingBySeatId = new Map(existing.map((row) => [row.seatId, row]));
          const incomingSeatIds = new Set(item.seats.map((s) => s.seatId));

          const toInsert: Prisma.SessionSeatCreateManyInput[] = [];
          let updated = 0;
          let preserved = 0;

          for (const seat of item.seats) {
            const current = existingBySeatId.get(seat.seatId);
            if (!current) {
              toInsert.push({
                sessionId,
                seatId: seat.seatId,
                rowLabelSnapshot: seat.rowLabel,
                seatNumberSnapshot: seat.seatNumber,
                status: SessionSeatStatus.AVAILABLE,
                salesClosed: false,
              });
              continue;
            }

            const hasHistory = current._count.orderItems > 0;
            const snapshotChanged =
              current.rowLabelSnapshot !== seat.rowLabel ||
              current.seatNumberSnapshot !== seat.seatNumber;

            if (current.status === SessionSeatStatus.AVAILABLE && !hasHistory && snapshotChanged) {
              await tx.sessionSeat.update({
                where: { id: current.id },
                data: {
                  rowLabelSnapshot: seat.rowLabel,
                  seatNumberSnapshot: seat.seatNumber,
                },
              });
              updated += 1;
            } else {
              preserved += 1;
            }
          }

          const toDeleteIds: string[] = [];
          for (const row of existing) {
            if (incomingSeatIds.has(row.seatId)) {
              continue;
            }
            if (row.status !== SessionSeatStatus.AVAILABLE || row._count.orderItems > 0) {
              throw new AppException(
                ERROR_CODES.INVENTORY_HISTORY_CONFLICT,
                `Cannot remove seat ${row.seatId} from session ${sessionId} because it is reserved, sold, or referenced by order history`,
                HttpStatus.CONFLICT,
              );
            }
            toDeleteIds.push(row.id);
          }

          if (toInsert.length > 0) {
            await tx.sessionSeat.createMany({
              data: toInsert,
              skipDuplicates: true,
            });
          }

          if (toDeleteIds.length > 0) {
            await tx.sessionSeat.deleteMany({
              where: {
                id: { in: toDeleteIds },
                status: SessionSeatStatus.AVAILABLE,
              },
            });
          }

          results.push({
            sessionId,
            status: 'SYNCED',
            inserted: toInsert.length,
            updated,
            deleted: toDeleteIds.length,
            preserved,
          });
        }

        return { sessions: results };
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Durably closes sales for one or more sessions, writes closed tombstones
   * for any seat snapshots not yet present, expires PENDING_PAYMENT orders,
   * fails PENDING payments, and releases reserved seats while preserving
   * PAID orders, SOLD seats, and order history.
   */
  async closeSales(dto: CloseSalesDto): Promise<CloseSessionSalesResult> {
    const reason = dto.reason ?? 'SESSION_SALES_CLOSED';
    return this.closeSessionsInternal(dto.sessions, reason);
  }

  /**
   * Safe durable retirement for an uncommitted or deleted draft session.
   * Uses the same closed-tombstone semantics as closeSales so delayed syncs
   * cannot resurrect or reopen the session.
   */
  async retireInventory(
    sessionId: string,
    dto: RetireInventoryDto,
  ): Promise<CloseSessionSalesResult> {
    const reason = dto.reason ?? 'SESSION_NOT_COMMITTED';
    return this.closeSessionsInternal(
      [{ sessionId, seats: dto.seats ?? [] }],
      reason,
    );
  }

  private async closeSessionsInternal(
    sessions: readonly CloseSalesSessionItemDto[],
    reason: string,
  ): Promise<CloseSessionSalesResult> {
    const totalSeats = sessions.reduce(
      (sum, item) => sum + (item.seats?.length ?? 0),
      0,
    );
    if (totalSeats > MAX_TOTAL_SEATS_PER_BATCH) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        `Close-sales batch contains ${totalSeats} total seat snapshots, exceeding the maximum of ${MAX_TOTAL_SEATS_PER_BATCH} seats per request`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const orderedIds = sortUniqueIds(sessions.map((s) => s.sessionId));
    const sessionsById = new Map(sessions.map((s) => [s.sessionId, s]));

    return this.prisma.$transaction(
      async (tx) => {
        await acquireSessionAdvisoryLocks(tx, orderedIds);

        let closedSeatRows = 0;
        let tombstonesInserted = 0;

        for (const sessionId of orderedIds) {
          const updated = await tx.sessionSeat.updateMany({
            where: { sessionId, salesClosed: false },
            data: { salesClosed: true },
          });
          closedSeatRows += updated.count;

          const item = sessionsById.get(sessionId);
          const seatSnapshots = item?.seats ?? [];
          if (seatSnapshots.length > 0) {
            const existingRows = await tx.sessionSeat.findMany({
              where: { sessionId },
              select: { seatId: true },
            });
            const existingSeatIds = new Set(existingRows.map((r) => r.seatId));
            const missingTombstones: Prisma.SessionSeatCreateManyInput[] = seatSnapshots
              .filter((seat) => !existingSeatIds.has(seat.seatId))
              .map((seat) => ({
                sessionId,
                seatId: seat.seatId,
                rowLabelSnapshot: seat.rowLabel,
                seatNumberSnapshot: seat.seatNumber,
                status: SessionSeatStatus.AVAILABLE,
                reservedOrderId: null,
                reservedUntil: null,
                salesClosed: true,
              }));

            if (missingTombstones.length > 0) {
              const created = await tx.sessionSeat.createMany({
                data: missingTombstones,
                skipDuplicates: true,
              });
              tombstonesInserted += created.count;
            }
          }
        }

        const pendingOrders = await tx.order.findMany({
          where: {
            sessionId: { in: orderedIds },
            status: OrderStatus.PENDING_PAYMENT,
          },
          select: { id: true },
        });

        const expiryResult = await expirePendingOrdersTx(
          tx,
          pendingOrders.map((o) => o.id),
          reason,
        );

        return {
          sessionIds: orderedIds,
          closedSeatRows,
          tombstonesInserted,
          ...expiryResult,
        };
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Authoritatively summarizes seat inventory for a single session under advisory lock
   * after lazily expiring overdue reservations.
   */
  async getInventorySummary(sessionId: string): Promise<SessionInventorySummary> {
    const batch = await this.getInventorySummariesBatch([sessionId]);
    return batch.sessions[0];
  }

  /**
   * Authoritatively summarizes seat inventory for a batch of sessions under sorted
   * advisory locks after lazily expiring overdue reservations.
   */
  async getInventorySummariesBatch(
    sessionIds: readonly string[],
  ): Promise<{ sessions: SessionInventorySummary[] }> {
    const orderedIds = sortUniqueIds(sessionIds);
    if (orderedIds.length === 0) {
      return { sessions: [] };
    }

    return this.prisma.$transaction(async (tx) => {
      await acquireSessionAdvisoryLocks(tx, orderedIds);

      const [clock] = await tx.$queryRaw<Array<{ db_now: Date }>>`SELECT NOW() AS db_now`;
      const dbNow = new Date(clock.db_now);

      const overdueOrders = await tx.order.findMany({
        where: {
          sessionId: { in: orderedIds },
          status: OrderStatus.PENDING_PAYMENT,
          expiresAt: { lte: dbNow },
        },
        select: { id: true },
      });
      if (overdueOrders.length > 0) {
        await expirePendingOrdersTx(
          tx,
          overdueOrders.map((o) => o.id),
          'RESERVATION_EXPIRED',
        );
      }

      const rows = await tx.$queryRaw<
        Array<{
          session_id: string;
          total_seats: bigint;
          sold_seats: bigint;
          active_reserved_seats: bigint;
          available_seats: bigint;
        }>
      >(
        Prisma.sql`
          SELECT
            session_id,
            COUNT(*)::bigint AS total_seats,
            COUNT(*) FILTER (WHERE status = 'SOLD')::bigint AS sold_seats,
            COUNT(*) FILTER (
              WHERE status = 'RESERVED' AND reserved_until IS NOT NULL AND reserved_until > ${dbNow}
            )::bigint AS active_reserved_seats,
            COUNT(*) FILTER (
              WHERE status = 'AVAILABLE'
                 OR (status = 'RESERVED' AND (reserved_until IS NULL OR reserved_until <= ${dbNow}))
            )::bigint AS available_seats
          FROM session_seats
          WHERE session_id IN (${Prisma.join(orderedIds.map((id) => Prisma.sql`${id}::uuid`))})
          GROUP BY session_id
        `,
      );

      const byId = new Map<string, SessionInventorySummary>();
      for (const row of rows) {
        byId.set(row.session_id, {
          sessionId: row.session_id,
          totalSeats: Number(row.total_seats),
          soldSeats: Number(row.sold_seats),
          activeReservedSeats: Number(row.active_reserved_seats),
          availableSeats: Number(row.available_seats),
        });
      }

      return {
        sessions: orderedIds.map(
          (sessionId) =>
            byId.get(sessionId) ?? {
              sessionId,
              totalSeats: 0,
              soldSeats: 0,
              activeReservedSeats: 0,
              availableSeats: 0,
            },
        ),
      };
    });
  }
}

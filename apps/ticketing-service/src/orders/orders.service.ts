import { HttpStatus, Injectable } from '@nestjs/common';
import {
  OrderStatus,
  PaymentStatus,
  Prisma,
  SessionSeatStatus,
} from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import type { PaginatedResult } from '../common/dto/pagination-query.dto.js';
import { acquireSessionAdvisoryLocks, sortUniqueIds } from '../common/utils/locks.util.js';
import {
  formatBigInt,
  parseNonNegativeBigInt,
  sumBigInts,
} from '../common/utils/money.util.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  EventManagementClientService,
  type SessionBatchMetadataItem,
} from '../event-management-client/event-management-client.service.js';
import { IdentityClientService } from '../identity-client/identity-client.service.js';
import {
  assertReservationAllowedByControl,
  expirePendingOrdersTx,
  lockSessionReservationControlTx,
} from '../session-seats/session-seats.service.js';
import type { CreateOrderDto, OrderListQueryDto } from './dto/order.dto.js';

export const RESERVATION_TTL_MINUTES = 10;

const ORDER_DETAIL_INCLUDE = {
  items: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      sessionSeat: {
        select: {
          id: true,
          seatId: true,
          rowLabelSnapshot: true,
          seatNumberSnapshot: true,
          status: true,
        },
      },
    },
  },
  payments: {
    orderBy: { createdAt: 'desc' as const },
    select: {
      id: true,
      amount: true,
      status: true,
      transactionRef: true,
      failureReason: true,
      createdAt: true,
      paidAt: true,
    },
  },
} satisfies Prisma.OrderInclude;

export type OrderWithDetails = Prisma.OrderGetPayload<{
  include: typeof ORDER_DETAIL_INCLUDE;
}>;

export function serializeOrder(order: OrderWithDetails) {
  return {
    id: order.id,
    tenantId: order.tenantId,
    userId: order.userId,
    sessionId: order.sessionId,
    eventId: order.eventId,
    eventTitle: order.eventTitle,
    eventCategory: order.eventCategory,
    venueCitySnapshot: order.venueCitySnapshot ?? null,
    totalAmount: formatBigInt(order.totalAmount),
    status: order.status,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    items: order.items.map((item) => ({
      id: item.id,
      sessionSeatId: item.sessionSeatId,
      seatId: item.sessionSeat.seatId,
      rowLabel: item.sessionSeat.rowLabelSnapshot,
      seatNumber: item.sessionSeat.seatNumberSnapshot,
      seatStatus: item.sessionSeat.status,
      unitPrice: formatBigInt(item.unitPrice),
    })),
    payments: order.payments.map((payment) => ({
      id: payment.id,
      amount: formatBigInt(payment.amount),
      status: payment.status,
      transactionRef: payment.transactionRef,
      failureReason: payment.failureReason,
      createdAt: payment.createdAt.toISOString(),
      paidAt: payment.paidAt ? payment.paidAt.toISOString() : null,
    })),
  };
}

/**
 * Organizer-facing order detail view. Intentionally omits expiresAt, transactionRef,
 * failureReason, buyer phone, and internal payment attempt diagnostics while exposing
 * venue/session schedule details from Event Management when available.
 */
export function serializeOrganizerOrderDetail(
  order: OrderWithDetails,
  buyerFullName: string | null,
  sessionMetadata: SessionBatchMetadataItem | null,
) {
  let latestSuccessPaidAt: Date | null = null;
  for (const payment of order.payments) {
    if (payment.status === PaymentStatus.SUCCESS && payment.paidAt) {
      if (
        !latestSuccessPaidAt ||
        payment.paidAt.getTime() > latestSuccessPaidAt.getTime()
      ) {
        latestSuccessPaidAt = payment.paidAt;
      }
    }
  }

  let latestPaymentStatus: PaymentStatus | null = null;
  if (latestSuccessPaidAt) {
    latestPaymentStatus = PaymentStatus.SUCCESS;
  } else if (order.payments.length > 0) {
    let latestPayment = order.payments[0];
    for (const payment of order.payments) {
      if (payment.createdAt.getTime() > latestPayment.createdAt.getTime()) {
        latestPayment = payment;
      }
    }
    latestPaymentStatus = latestPayment.status;
  }

  const trimmedSnapshotCity = order.venueCitySnapshot?.trim() ?? '';

  return {
    id: order.id,
    createdAt: order.createdAt.toISOString(),
    buyerFullName,
    eventTitle: order.eventTitle,
    city: trimmedSnapshotCity.length > 0 ? trimmedSnapshotCity : null,
    venueName: sessionMetadata?.venueName ?? null,
    slotDate: sessionMetadata?.slotDate ?? null,
    startTime: sessionMetadata?.startTime ?? null,
    endTime: sessionMetadata?.endTime ?? null,
    items: order.items.map((item) => ({
      id: item.id,
      sessionSeatId: item.sessionSeatId,
      seatId: item.sessionSeat.seatId,
      rowLabel: item.sessionSeat.rowLabelSnapshot,
      seatNumber: item.sessionSeat.seatNumberSnapshot,
      unitPrice: formatBigInt(item.unitPrice),
    })),
    totalAmount: formatBigInt(order.totalAmount),
    status: order.status,
    paymentStatus: latestPaymentStatus,
    paidAt: latestSuccessPaidAt ? latestSuccessPaidAt.toISOString() : null,
  };
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventManagementClient: EventManagementClientService,
    private readonly identityClient: IdentityClientService,
  ) {}

  async createOrder(userId: string, dto: CreateOrderDto) {
    const context = await this.eventManagementClient.getSessionTicketingContext(
      dto.sessionId,
    );

    const salesStarted =
      !context.salesStartAt || Date.parse(context.salesStartAt) <= Date.now();

    if (
      context.eventStatus !== 'PUBLISHED' ||
      context.sessionStatus !== 'SCHEDULED' ||
      context.eventPendingOperation !== null ||
      context.sessionPendingOperation !== null ||
      context.salesEligible === false ||
      !salesStarted
    ) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_SALEABLE,
        'This session is not open for ticket sales',
        HttpStatus.CONFLICT,
      );
    }

    const orderedSeatIds = sortUniqueIds(dto.seatIds);
    const unitPrice = parseNonNegativeBigInt(context.ticketPrice, 'ticketPrice');
    const totalAmount = sumBigInts(
      orderedSeatIds.map(() => unitPrice),
      'totalAmount',
    );

    const created = await this.prisma.$transaction(async (tx) => {
      await acquireSessionAdvisoryLocks(tx, [dto.sessionId]);

      const control = await lockSessionReservationControlTx(tx, dto.sessionId);
      assertReservationAllowedByControl(control, context.sessionRevision);

      const [clock] = await tx.$queryRaw<
        Array<{ db_now: Date; db_expires_at: Date }>
      >`SELECT NOW() AS db_now, NOW() + (${RESERVATION_TTL_MINUTES} * INTERVAL '1 minute') AS db_expires_at`;

      const dbNow = new Date(clock.db_now);
      const dbExpiresAt = new Date(clock.db_expires_at);

      // Lazily expire overdue reservations for this session under the same lock order.
      const overdueOrders = await tx.order.findMany({
        where: {
          sessionId: dto.sessionId,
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

      const [sessionState] = await tx.$queryRaw<
        Array<{ total_rows: bigint; closed_rows: bigint }>
      >`
        SELECT
          COUNT(*)::bigint AS total_rows,
          COUNT(*) FILTER (WHERE sales_closed = true)::bigint AS closed_rows
        FROM session_seats
        WHERE session_id = ${dto.sessionId}::uuid
      `;

      if (BigInt(sessionState.closed_rows) > 0n) {
        throw new AppException(
          ERROR_CODES.SESSION_SALES_CLOSED,
          'Ticket sales for this session have been closed',
          HttpStatus.CONFLICT,
        );
      }

      if (BigInt(sessionState.total_rows) === 0n) {
        throw new AppException(
          ERROR_CODES.SESSION_NOT_SALEABLE,
          'Seat inventory for this session has not been initialized',
          HttpStatus.CONFLICT,
        );
      }

      const lockedSeats = await tx.$queryRaw<
        Array<{
          id: string;
          seat_id: string;
          status: SessionSeatStatus;
          sales_closed: boolean;
        }>
      >(
        Prisma.sql`
          SELECT id, seat_id, status, sales_closed
          FROM session_seats
          WHERE session_id = ${dto.sessionId}::uuid
            AND seat_id IN (${Prisma.join(orderedSeatIds.map((id) => Prisma.sql`${id}::uuid`))})
          ORDER BY id ASC
          FOR UPDATE
        `,
      );

      if (lockedSeats.length !== orderedSeatIds.length) {
        throw new AppException(
          ERROR_CODES.SEAT_NOT_FOUND,
          'One or more requested seats do not exist in this session',
          HttpStatus.NOT_FOUND,
        );
      }

      const unavailableSeat = lockedSeats.find(
        (seat) => seat.status !== SessionSeatStatus.AVAILABLE || seat.sales_closed,
      );
      if (unavailableSeat) {
        throw new AppException(
          ERROR_CODES.SEAT_NOT_AVAILABLE,
          'One or more requested seats are no longer available',
          HttpStatus.CONFLICT,
        );
      }

      const order = await tx.order.create({
        data: {
          tenantId: context.tenantId,
          userId,
          sessionId: context.sessionId,
          eventId: context.eventId,
          eventTitle: context.eventTitle,
          eventCategory: context.eventCategory,
          venueCitySnapshot: context.venueCity ?? null,
          totalAmount,
          status: OrderStatus.PENDING_PAYMENT,
          createdAt: dbNow,
          expiresAt: dbExpiresAt,
        },
      });

      await tx.orderItem.createMany({
        data: lockedSeats.map((seat) => ({
          orderId: order.id,
          sessionSeatId: seat.id,
          unitPrice,
          createdAt: dbNow,
        })),
      });

      const reservedUpdate = await tx.sessionSeat.updateMany({
        where: {
          id: { in: lockedSeats.map((seat) => seat.id) },
          status: SessionSeatStatus.AVAILABLE,
          salesClosed: false,
        },
        data: {
          status: SessionSeatStatus.RESERVED,
          reservedOrderId: order.id,
          reservedUntil: dbExpiresAt,
        },
      });

      if (reservedUpdate.count !== lockedSeats.length) {
        throw new AppException(
          ERROR_CODES.SEAT_NOT_AVAILABLE,
          'One or more requested seats were reserved concurrently',
          HttpStatus.CONFLICT,
        );
      }

      return tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: ORDER_DETAIL_INCLUDE,
      });
    });

    return serializeOrder(created);
  }

  async getCustomerOrder(userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        userId,
      },
      include: ORDER_DETAIL_INCLUDE,
    });

    if (!order) {
      throw new AppException(
        ERROR_CODES.ORDER_NOT_FOUND,
        'Order was not found',
        HttpStatus.NOT_FOUND,
      );
    }

    return serializeOrder(order);
  }

  async listCustomerOrders(
    userId: string,
    query: OrderListQueryDto,
  ): Promise<PaginatedResult<ReturnType<typeof serializeOrder>>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Prisma.OrderWhereInput = {
      userId,
      ...(query.status ? { status: query.status } : {}),
    };

    const [orders, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: ORDER_DETAIL_INCLUDE,
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      items: orders.map(serializeOrder),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async listTenantOrders(
    tenantId: string,
    query: OrderListQueryDto,
  ): Promise<
    PaginatedResult<ReturnType<typeof serializeOrder> & { buyerFullName: string | null }>
  > {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Prisma.OrderWhereInput = {
      tenantId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.eventId ? { eventId: query.eventId } : {}),
      ...(query.sessionId ? { sessionId: query.sessionId } : {}),
      ...(query.city ? { venueCitySnapshot: query.city } : {}),
    };

    const [orders, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: ORDER_DETAIL_INCLUDE,
      }),
      this.prisma.order.count({ where }),
    ]);

    const nameMap = await this.identityClient.batchLookupUsers(
      orders.map((order) => order.userId),
    );

    return {
      items: orders.map((order) => ({
        ...serializeOrder(order),
        buyerFullName: nameMap.get(order.userId) ?? null,
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async getTenantOrderDetail(tenantId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        tenantId,
      },
      include: ORDER_DETAIL_INCLUDE,
    });

    if (!order) {
      throw new AppException(
        ERROR_CODES.ORDER_NOT_FOUND,
        'Order was not found for this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    const [nameMap, metadataMap] = await Promise.all([
      this.identityClient.batchLookupUsers([order.userId]),
      this.eventManagementClient.getBatchSessionMetadata([order.sessionId]),
    ]);
    const rawMeta = metadataMap.get(order.sessionId) ?? null;
    const sessionMetadata = rawMeta && rawMeta.tenantId === tenantId ? rawMeta : null;

    return serializeOrganizerOrderDetail(
      order,
      nameMap.get(order.userId) ?? null,
      sessionMetadata,
    );
  }

  async getTenantSessionSalesSummary(tenantId: string, sessionId: string) {
    const context = await this.eventManagementClient.getSessionTicketingContext(
      sessionId,
    );

    if (context.tenantId !== tenantId) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_FOUND,
        'Session was not found for this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    const [paidOrdersAgg, soldItemsCount, seatCounts, statusCounts] =
      await this.prisma.$transaction([
        this.prisma.order.aggregate({
          where: {
            tenantId,
            sessionId,
            status: OrderStatus.PAID,
          },
          _count: { id: true },
          _sum: { totalAmount: true },
        }),
        this.prisma.orderItem.count({
          where: {
            order: {
              tenantId,
              sessionId,
              status: OrderStatus.PAID,
            },
          },
        }),
        this.prisma.sessionSeat.groupBy({
          by: ['status'],
          where: { sessionId },
          orderBy: { status: 'asc' },
          _count: { _all: true },
        }),
        this.prisma.order.groupBy({
          by: ['status'],
          where: { tenantId, sessionId },
          orderBy: { status: 'asc' },
          _count: { _all: true },
        }),
      ]);

    const seatsByStatus: Record<SessionSeatStatus, number> = {
      AVAILABLE: 0,
      RESERVED: 0,
      SOLD: 0,
    };
    for (const row of seatCounts) {
      const countAll =
        typeof row._count === 'object' && row._count !== null ? row._count._all ?? 0 : 0;
      seatsByStatus[row.status] = countAll;
    }

    const ordersByStatus: Record<OrderStatus, number> = {
      PENDING_PAYMENT: 0,
      PAID: 0,
      PAYMENT_FAILED: 0,
      EXPIRED: 0,
    };
    for (const row of statusCounts) {
      const countAll =
        typeof row._count === 'object' && row._count !== null ? row._count._all ?? 0 : 0;
      ordersByStatus[row.status] = countAll;
    }

    const grossRevenue = paidOrdersAgg._sum.totalAmount ?? 0n;

    return {
      tenantId,
      sessionId,
      eventId: context.eventId,
      eventTitle: context.eventTitle,
      eventCategory: context.eventCategory,
      eventStatus: context.eventStatus,
      sessionStatus: context.sessionStatus,
      ticketPrice: context.ticketPrice,
      paidOrdersCount: paidOrdersAgg._count.id,
      soldSeatsCount: soldItemsCount,
      grossRevenue: formatBigInt(grossRevenue),
      seatsByStatus,
      ordersByStatus,
    };
  }
}

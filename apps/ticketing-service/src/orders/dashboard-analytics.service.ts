import { HttpStatus, Injectable } from '@nestjs/common';
import { OrderStatus, PaymentStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import {
  BUSINESS_TIMEZONE,
  addDaysToDateOnly,
  formatDateInTehran,
  getTehranDateRangeUtcBounds,
  getTehranMonthKey,
  getTehranSaturdayWeekKey,
  getTehranYearKey,
  parseIsoDateOnly,
} from '../common/utils/business-time.util.js';
import { formatBigInt } from '../common/utils/money.util.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  EventManagementClientService,
  type SessionBatchMetadataItem,
  type TenantEventSummaryItem,
} from '../event-management-client/event-management-client.service.js';
import { IdentityClientService } from '../identity-client/identity-client.service.js';
import {
  DashboardGroupBy,
  type DashboardAnalyticsQueryDto,
} from './dto/dashboard-analytics.dto.js';

export interface CanonicalPaidOrderInput {
  orderId: string;
  userId: string;
  eventId: string;
  eventTitle: string;
  eventCategory: string;
  sessionId: string;
  venueCitySnapshot: string | null;
  totalAmount: bigint;
  seatsCount: number;
  payments: ReadonlyArray<{
    status: PaymentStatus;
    paidAt: Date | null;
  }>;
}

export interface CanonicalPaidOrderRecord {
  orderId: string;
  userId: string;
  eventId: string;
  eventTitle: string;
  eventCategory: string;
  sessionId: string;
  venueCitySnapshot: string | null;
  totalAmount: bigint;
  seatsCount: number;
  paidAt: Date;
}

/**
 * Deduplicates payment rows per PAID order so retry attempts never double-count revenue.
 * Strictly requires a SUCCESS Payment with a non-null paidAt timestamp; orders without
 * a valid SUCCESS payment paidAt are excluded (never falling back to order.createdAt).
 * When multiple valid SUCCESS payments exist, the latest paidAt wins.
 */
export function selectCanonicalPaidOrders(
  rows: readonly CanonicalPaidOrderInput[],
): CanonicalPaidOrderRecord[] {
  const byOrderId = new Map<string, CanonicalPaidOrderRecord>();

  for (const row of rows) {
    let canonicalPaidAt: Date | null = null;
    for (const payment of row.payments) {
      if (payment.status !== PaymentStatus.SUCCESS || !payment.paidAt) {
        continue;
      }
      if (!canonicalPaidAt || payment.paidAt.getTime() > canonicalPaidAt.getTime()) {
        canonicalPaidAt = payment.paidAt;
      }
    }

    if (!canonicalPaidAt) {
      continue;
    }

    const existing = byOrderId.get(row.orderId);
    if (!existing || canonicalPaidAt.getTime() > existing.paidAt.getTime()) {
      byOrderId.set(row.orderId, {
        orderId: row.orderId,
        userId: row.userId,
        eventId: row.eventId,
        eventTitle: row.eventTitle,
        eventCategory: row.eventCategory,
        sessionId: row.sessionId,
        venueCitySnapshot: row.venueCitySnapshot,
        totalAmount: row.totalAmount,
        seatsCount: row.seatsCount,
        paidAt: canonicalPaidAt,
      });
    }
  }

  return [...byOrderId.values()];
}

export interface BuildDashboardAnalyticsParams {
  from: string;
  to: string;
  groupBy: DashboardGroupBy;
  canonicalPaidOrders: readonly CanonicalPaidOrderRecord[];
  ordersByStatus: Record<OrderStatus, number>;
  tenantEvents: readonly TenantEventSummaryItem[];
  sessionMetadataMap: ReadonlyMap<string, SessionBatchMetadataItem>;
  sessionCapacityRows: ReadonlyArray<{
    sessionId: string;
    totalSeats: number;
    soldSeats: number;
    activeReservedSeats: number;
    availableSeats: number;
  }>;
  recentOrders: ReadonlyArray<{
    id: string;
    userId: string;
    buyerFullName: string | null;
    eventId: string;
    eventTitle: string;
    sessionId: string;
    venueCitySnapshot: string | null;
    totalAmount: bigint;
    status: OrderStatus;
    seatsCount: number;
    createdAt: Date;
    paidAt: Date | null;
  }>;
}

function getBucketKey(paidAt: Date, groupBy: DashboardGroupBy): string {
  switch (groupBy) {
    case DashboardGroupBy.WEEK:
      return getTehranSaturdayWeekKey(paidAt);
    case DashboardGroupBy.MONTH:
      return getTehranMonthKey(paidAt);
    case DashboardGroupBy.YEAR:
      return getTehranYearKey(paidAt);
    case DashboardGroupBy.DAY:
    default:
      return formatDateInTehran(paidAt);
  }
}

export function buildDashboardAnalyticsFromRows(params: BuildDashboardAnalyticsParams) {
  const { startUtc, endExclusiveUtc } = getTehranDateRangeUtcBounds(params.from, params.to);
  const startMs = startUtc.getTime();
  const endMs = endExclusiveUtc.getTime();

  const inRangeOrders = params.canonicalPaidOrders.filter((order) => {
    const t = order.paidAt.getTime();
    return t >= startMs && t < endMs;
  });

  let grossRevenue = 0n;
  let soldSeatsCount = 0;

  const seriesMap = new Map<
    string,
    { period: string; revenue: bigint; ordersCount: number; seatsSold: number }
  >();
  const cityMap = new Map<
    string,
    { city: string | null; revenue: bigint; ordersCount: number; seatsSold: number }
  >();
  const eventMap = new Map<
    string,
    {
      eventId: string;
      eventTitle: string;
      eventCategory: string;
      eventStatus: string | null;
      revenue: bigint;
      ordersCount: number;
      seatsSold: number;
    }
  >();

  // Seed zero-sales events from Event Management first
  for (const ev of params.tenantEvents) {
    eventMap.set(ev.id, {
      eventId: ev.id,
      eventTitle: ev.title,
      eventCategory: ev.category,
      eventStatus: ev.status,
      revenue: 0n,
      ordersCount: 0,
      seatsSold: 0,
    });
  }

  const uniqueCustomerIds = new Set<string>();

  for (const order of inRangeOrders) {
    grossRevenue += order.totalAmount;
    soldSeatsCount += order.seatsCount;
    uniqueCustomerIds.add(order.userId);

    const bucketKey = getBucketKey(order.paidAt, params.groupBy);
    const seriesEntry = seriesMap.get(bucketKey) ?? {
      period: bucketKey,
      revenue: 0n,
      ordersCount: 0,
      seatsSold: 0,
    };
    seriesEntry.revenue += order.totalAmount;
    seriesEntry.ordersCount += 1;
    seriesEntry.seatsSold += order.seatsCount;
    seriesMap.set(bucketKey, seriesEntry);

    const metadata = params.sessionMetadataMap.get(order.sessionId);
    const trimmedSnapshotCity = order.venueCitySnapshot?.trim() ?? '';
    const resolvedCity = trimmedSnapshotCity.length > 0 ? trimmedSnapshotCity : null;
    const cityKey = resolvedCity ?? '__UNKNOWN__';
    const cityEntry = cityMap.get(cityKey) ?? {
      city: resolvedCity,
      revenue: 0n,
      ordersCount: 0,
      seatsSold: 0,
    };
    cityEntry.revenue += order.totalAmount;
    cityEntry.ordersCount += 1;
    cityEntry.seatsSold += order.seatsCount;
    cityMap.set(cityKey, cityEntry);

    const existingEvent = eventMap.get(order.eventId) ?? {
      eventId: order.eventId,
      eventTitle: metadata?.eventTitle ?? order.eventTitle,
      eventCategory: metadata?.eventCategory ?? order.eventCategory,
      eventStatus: metadata?.eventStatus ?? null,
      revenue: 0n,
      ordersCount: 0,
      seatsSold: 0,
    };
    existingEvent.revenue += order.totalAmount;
    existingEvent.ordersCount += 1;
    existingEvent.seatsSold += order.seatsCount;
    eventMap.set(order.eventId, existingEvent);
  }

  const paidOrdersCount = inRangeOrders.length;
  const uniqueCustomers = uniqueCustomerIds.size;
  const averageOrderValue =
    paidOrdersCount > 0 ? grossRevenue / BigInt(paidOrdersCount) : 0n;

  const series = [...seriesMap.values()]
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((entry) => ({
      period: entry.period,
      revenue: formatBigInt(entry.revenue),
      ordersCount: entry.ordersCount,
      seatsSold: entry.seatsSold,
    }));

  const salesByCity = [...cityMap.values()]
    .sort((a, b) => (a.revenue === b.revenue ? 0 : a.revenue > b.revenue ? -1 : 1))
    .map((entry) => ({
      city: entry.city,
      revenue: formatBigInt(entry.revenue),
      ordersCount: entry.ordersCount,
      seatsSold: entry.seatsSold,
    }));

  const eventPerformance = [...eventMap.values()]
    .sort((a, b) => {
      if (a.revenue !== b.revenue) {
        return a.revenue > b.revenue ? -1 : 1;
      }
      return a.eventTitle.localeCompare(b.eventTitle);
    })
    .map((entry) => ({
      eventId: entry.eventId,
      eventTitle: entry.eventTitle,
      eventCategory: entry.eventCategory,
      eventStatus: entry.eventStatus,
      revenue: formatBigInt(entry.revenue),
      ordersCount: entry.ordersCount,
      seatsSold: entry.seatsSold,
    }));

  const sessionCapacity = params.sessionCapacityRows.map((cap) => {
    const metadata = params.sessionMetadataMap.get(cap.sessionId);
    return {
      sessionId: cap.sessionId,
      eventId: metadata?.eventId ?? null,
      eventTitle: metadata?.eventTitle ?? null,
      eventStatus: metadata?.eventStatus ?? null,
      sessionStatus: metadata?.sessionStatus ?? null,
      venueName: metadata?.venueName ?? null,
      venueCity: metadata?.venueCity ?? null,
      slotDate: metadata?.slotDate ?? null,
      startTime: metadata?.startTime ?? null,
      endTime: metadata?.endTime ?? null,
      totalSeats: cap.totalSeats,
      soldSeats: cap.soldSeats,
      activeReservedSeats: cap.activeReservedSeats,
      availableSeats: cap.availableSeats,
      occupancyPercent:
        cap.totalSeats > 0
          ? Number(((cap.soldSeats / cap.totalSeats) * 100).toFixed(2))
          : 0,
    };
  });

  const recentOrders = params.recentOrders.map((order) => ({
    id: order.id,
    userId: order.userId,
    buyerFullName: order.buyerFullName,
    eventId: order.eventId,
    eventTitle: order.eventTitle,
    sessionId: order.sessionId,
    venueCitySnapshot: order.venueCitySnapshot,
    totalAmount: formatBigInt(order.totalAmount),
    status: order.status,
    seatsCount: order.seatsCount,
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt ? order.paidAt.toISOString() : null,
  }));

  return {
    timezone: BUSINESS_TIMEZONE,
    range: {
      from: params.from,
      to: params.to,
      groupBy: params.groupBy,
      weekStartsOn: 'SATURDAY',
    },
    summary: {
      grossRevenue: formatBigInt(grossRevenue),
      paidOrdersCount,
      soldSeatsCount,
      uniqueCustomers,
      averageOrderValue: formatBigInt(averageOrderValue),
      ordersByStatus: params.ordersByStatus,
    },
    series,
    salesByCity,
    eventPerformance,
    sessionCapacity,
    recentOrders,
  };
}

@Injectable()
export class DashboardAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventManagementClient: EventManagementClientService,
    private readonly identityClient: IdentityClientService,
  ) {}

  async getDashboardAnalytics(
    tenantId: string,
    query: DashboardAnalyticsQueryDto,
    authorizationHeader?: string,
  ) {
    const todayTehran = formatDateInTehran(new Date());
    const from = query.from ?? addDaysToDateOnly(todayTehran, -29);
    const to = query.to ?? todayTehran;
    const groupBy = query.groupBy ?? DashboardGroupBy.DAY;

    if (!parseIsoDateOnly(from) || !parseIsoDateOnly(to)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'from and to must be valid YYYY-MM-DD calendar dates',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (from > to) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'from date cannot be after to date',
        HttpStatus.BAD_REQUEST,
      );
    }

    const { startUtc, endExclusiveUtc } = getTehranDateRangeUtcBounds(from, to);

    // Date semantics across dashboard sections:
    // - Paid metrics, series, salesByCity, and eventPerformance use Payment.paidAt (Asia/Tehran [from, to]).
    // - ordersByStatus uses Order.createdAt (Asia/Tehran [from, to]).
    // - sessionCapacity uses authoritative session slotDate in [from, to] from Event Management.
    const paidWhere = {
      tenantId,
      status: OrderStatus.PAID,
      ...(query.eventId ? { eventId: query.eventId } : {}),
      payments: {
        some: {
          status: PaymentStatus.SUCCESS,
          paidAt: { gte: startUtc, lt: endExclusiveUtc },
        },
      },
    };

    const orderBaseWhere = {
      tenantId,
      ...(query.eventId ? { eventId: query.eventId } : {}),
    };

    const orderStatusWhere = {
      ...orderBaseWhere,
      createdAt: { gte: startUtc, lt: endExclusiveUtc },
    };

    const [paidOrdersRaw, statusCounts, recentOrdersRaw] =
      await this.prisma.$transaction([
        this.prisma.order.findMany({
          where: paidWhere,
          select: {
            id: true,
            userId: true,
            eventId: true,
            eventTitle: true,
            eventCategory: true,
            sessionId: true,
            venueCitySnapshot: true,
            totalAmount: true,
            _count: { select: { items: true } },
            payments: {
              where: { status: PaymentStatus.SUCCESS, paidAt: { not: null } },
              select: { status: true, paidAt: true },
            },
          },
        }),
        this.prisma.order.groupBy({
          by: ['status'],
          where: orderStatusWhere,
          orderBy: { status: 'asc' },
          _count: { _all: true },
        }),
        this.prisma.order.findMany({
          where: orderBaseWhere,
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true,
            userId: true,
            eventId: true,
            eventTitle: true,
            sessionId: true,
            venueCitySnapshot: true,
            totalAmount: true,
            status: true,
            createdAt: true,
            _count: { select: { items: true } },
            payments: {
              where: { status: PaymentStatus.SUCCESS, paidAt: { not: null } },
              orderBy: { paidAt: 'desc' },
              take: 1,
              select: { paidAt: true },
            },
          },
        }),
      ]);

    const ordersByStatus: Record<OrderStatus, number> = {
      PENDING_PAYMENT: 0,
      PAID: 0,
      PAYMENT_FAILED: 0,
      EXPIRED: 0,
    };
    for (const row of statusCounts) {
      ordersByStatus[row.status] =
        typeof row._count === 'object' && row._count !== null ? row._count._all ?? 0 : 0;
    }

    const canonicalPaidOrders = selectCanonicalPaidOrders(
      paidOrdersRaw.map((order) => ({
        orderId: order.id,
        userId: order.userId,
        eventId: order.eventId,
        eventTitle: order.eventTitle,
        eventCategory: order.eventCategory,
        sessionId: order.sessionId,
        venueCitySnapshot: order.venueCitySnapshot,
        totalAmount: order.totalAmount,
        seatsCount: order._count.items,
        payments: order.payments,
      })),
    );

    const [authoritativeSessions, rawTenantEvents, buyerNameMap] = await Promise.all([
      this.eventManagementClient.listTenantSessionsByDateRange(
        tenantId,
        from,
        to,
        query.eventId,
      ),
      this.eventManagementClient.listTenantEventsForAnalytics(
        tenantId,
        authorizationHeader,
      ),
      this.identityClient.batchLookupUsers(recentOrdersRaw.map((o) => o.userId)),
    ]);

    const sessionMetadataMap = new Map<string, SessionBatchMetadataItem>();
    for (const item of authoritativeSessions) {
      if (item.tenantId === tenantId) {
        sessionMetadataMap.set(item.sessionId, item);
      }
    }

    const extraSessionIds = [
      ...new Set([
        ...canonicalPaidOrders.map((o) => o.sessionId),
        ...recentOrdersRaw.map((o) => o.sessionId),
      ]),
    ].filter((sessionId) => !sessionMetadataMap.has(sessionId));

    if (extraSessionIds.length > 0) {
      const extraMetadata =
        await this.eventManagementClient.getBatchSessionMetadata(extraSessionIds);
      for (const [sessionId, item] of extraMetadata.entries()) {
        if (item.tenantId === tenantId) {
          sessionMetadataMap.set(sessionId, item);
        }
      }
    }

    const capacitySessionIds = [
      ...new Set(
        authoritativeSessions
          .filter((item) => item.tenantId === tenantId)
          .map((item) => item.sessionId),
      ),
    ];

    // Live DB-clock seat capacity excluding expired reservations and sales-closed seats for authoritative sessions
    const capacityBySessionId = new Map<
      string,
      {
        totalSeats: number;
        soldSeats: number;
        activeReservedSeats: number;
        availableSeats: number;
      }
    >();

    if (capacitySessionIds.length > 0) {
      const rows = await this.prisma.$queryRaw<
        Array<{
          session_id: string;
          total_seats: bigint;
          sold_seats: bigint;
          active_reserved_seats: bigint;
          available_seats: bigint;
        }>
      >`
        SELECT
          session_id,
          COUNT(*)::bigint AS total_seats,
          COUNT(*) FILTER (WHERE status = 'SOLD')::bigint AS sold_seats,
          COUNT(*) FILTER (
            WHERE status = 'RESERVED' AND (reserved_until IS NULL OR reserved_until > NOW())
          )::bigint AS active_reserved_seats,
          COUNT(*) FILTER (
            WHERE sales_closed = false
              AND (
                status = 'AVAILABLE'
                OR (status = 'RESERVED' AND reserved_until IS NOT NULL AND reserved_until <= NOW())
              )
          )::bigint AS available_seats
        FROM session_seats
        WHERE session_id = ANY(${capacitySessionIds}::uuid[])
        GROUP BY session_id
      `;

      for (const row of rows) {
        capacityBySessionId.set(row.session_id, {
          totalSeats: Number(row.total_seats),
          soldSeats: Number(row.sold_seats),
          activeReservedSeats: Number(row.active_reserved_seats),
          availableSeats: Number(row.available_seats),
        });
      }
    }

    const sessionCapacityRows = capacitySessionIds.map((sessionId) => {
      const counts = capacityBySessionId.get(sessionId);
      return {
        sessionId,
        totalSeats: counts?.totalSeats ?? 0,
        soldSeats: counts?.soldSeats ?? 0,
        activeReservedSeats: counts?.activeReservedSeats ?? 0,
        availableSeats: counts?.availableSeats ?? 0,
      };
    });

    const filteredTenantEvents = query.eventId
      ? rawTenantEvents.filter((ev) => ev.id === query.eventId)
      : rawTenantEvents;

    return buildDashboardAnalyticsFromRows({
      from,
      to,
      groupBy,
      canonicalPaidOrders,
      ordersByStatus,
      tenantEvents: filteredTenantEvents,
      sessionMetadataMap,
      sessionCapacityRows,
      recentOrders: recentOrdersRaw.map((order) => ({
        id: order.id,
        userId: order.userId,
        buyerFullName: buyerNameMap.get(order.userId) ?? null,
        eventId: order.eventId,
        eventTitle: order.eventTitle,
        sessionId: order.sessionId,
        venueCitySnapshot: order.venueCitySnapshot,
        totalAmount: order.totalAmount,
        status: order.status,
        seatsCount: order._count.items,
        createdAt: order.createdAt,
        paidAt: order.payments[0]?.paidAt ?? null,
      })),
    });
  }
}

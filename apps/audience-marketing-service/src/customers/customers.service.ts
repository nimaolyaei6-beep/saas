import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  buildPaginationMeta,
  type PaginationMetaDto,
  type PaginationQueryDto,
} from '../common/dto/pagination-query.dto.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { formatExactAmount, parseNonNegativeBigInt } from '../common/utils/money.util.js';
import { PrismaService } from '../database/prisma.service.js';

export interface OrderPaidRecordInput {
  tenantId: string;
  orderId: string;
  userId: string;
  sessionId: string;
  eventId: string;
  eventTitle: string;
  eventCategory: string;
  amount: string;
  paidAt: string;
}

export interface RecordOrderPaidResult {
  inserted: boolean;
  purchaseHistoryId: string | null;
}

export interface AudienceCustomerResponse {
  id: string;
  tenantId: string;
  userId: string;
  firstPurchaseAt: Date;
  lastPurchaseAt: Date;
  purchaseCount: number;
  totalSpent: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PurchaseHistoryItemResponse {
  id: string;
  tenantId: string;
  userId: string;
  orderId: string;
  sessionId: string;
  eventId: string;
  eventCategory: string;
  eventTitle: string;
  amount: string;
  purchasedAt: Date;
  createdAt: Date;
}

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Atomically records a successful OrderPaid event into purchase_history and
   * updates audience_profiles ONLY when the order_id is newly inserted.
   * Safe under duplicate redelivery, concurrent purchases, and out-of-order paidAt.
   */
  async recordOrderPaid(input: OrderPaidRecordInput): Promise<RecordOrderPaidResult> {
    const exactAmount = parseNonNegativeBigInt(input.amount).toString(10);
    const purchasedAt = new Date(input.paidAt);
    if (Number.isNaN(purchasedAt.getTime())) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'OrderPaid paidAt timestamp is invalid',
        HttpStatus.BAD_REQUEST,
      );
    }

    const historyId = randomUUID();
    const profileId = randomUUID();

    return this.prisma.$transaction(async (tx) => {
      const insertedRows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "purchase_history" (
          "id",
          "tenant_id",
          "user_id",
          "order_id",
          "session_id",
          "event_id",
          "event_category",
          "event_title",
          "amount",
          "purchased_at",
          "created_at"
        )
        VALUES (
          ${historyId}::uuid,
          ${input.tenantId}::uuid,
          ${input.userId}::uuid,
          ${input.orderId}::uuid,
          ${input.sessionId}::uuid,
          ${input.eventId}::uuid,
          ${input.eventCategory},
          ${input.eventTitle},
          ${exactAmount}::numeric(20, 0),
          ${purchasedAt}::timestamptz,
          NOW()
        )
        ON CONFLICT ("order_id") DO NOTHING
        RETURNING "id"
      `;

      if (insertedRows.length === 0) {
        return { inserted: false, purchaseHistoryId: null };
      }

      await tx.$executeRaw`
        INSERT INTO "audience_profiles" (
          "id",
          "tenant_id",
          "user_id",
          "first_purchase_at",
          "last_purchase_at",
          "purchase_count",
          "total_spent",
          "created_at",
          "updated_at"
        )
        VALUES (
          ${profileId}::uuid,
          ${input.tenantId}::uuid,
          ${input.userId}::uuid,
          ${purchasedAt}::timestamptz,
          ${purchasedAt}::timestamptz,
          1,
          ${exactAmount}::numeric(38, 0),
          NOW(),
          NOW()
        )
        ON CONFLICT ("tenant_id", "user_id") DO UPDATE SET
          "first_purchase_at" = LEAST("audience_profiles"."first_purchase_at", EXCLUDED."first_purchase_at"),
          "last_purchase_at" = GREATEST("audience_profiles"."last_purchase_at", EXCLUDED."last_purchase_at"),
          "purchase_count" = "audience_profiles"."purchase_count" + 1,
          "total_spent" = "audience_profiles"."total_spent" + EXCLUDED."total_spent",
          "updated_at" = NOW()
      `;

      return { inserted: true, purchaseHistoryId: insertedRows[0].id };
    });
  }

  async listCustomers(
    tenantId: string,
    query: PaginationQueryDto,
  ): Promise<{ items: AudienceCustomerResponse[]; meta: PaginationMetaDto }> {
    const skip = (query.page - 1) * query.limit;
    const [profiles, total] = await this.prisma.$transaction([
      this.prisma.audienceProfile.findMany({
        where: { tenantId },
        orderBy: [{ lastPurchaseAt: 'desc' }, { userId: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.audienceProfile.count({ where: { tenantId } }),
    ]);

    return {
      items: profiles.map(mapCustomerProfile),
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async getCustomer(
    tenantId: string,
    userId: string,
  ): Promise<AudienceCustomerResponse> {
    const profile = await this.prisma.audienceProfile.findUnique({
      where: {
        tenantId_userId: {
          tenantId,
          userId,
        },
      },
    });

    if (!profile) {
      throw new AppException(
        ERROR_CODES.CUSTOMER_NOT_FOUND,
        'Customer profile was not found in this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    return mapCustomerProfile(profile);
  }

  async listCustomerPurchases(
    tenantId: string,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<{ items: PurchaseHistoryItemResponse[]; meta: PaginationMetaDto }> {
    const profile = await this.prisma.audienceProfile.findUnique({
      where: {
        tenantId_userId: {
          tenantId,
          userId,
        },
      },
      select: { id: true },
    });

    if (!profile) {
      throw new AppException(
        ERROR_CODES.CUSTOMER_NOT_FOUND,
        'Customer profile was not found in this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    const skip = (query.page - 1) * query.limit;
    const [purchases, total] = await this.prisma.$transaction([
      this.prisma.purchaseHistory.findMany({
        where: { tenantId, userId },
        orderBy: [{ purchasedAt: 'desc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.purchaseHistory.count({ where: { tenantId, userId } }),
    ]);

    return {
      items: purchases.map(mapPurchaseHistoryItem),
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }
}

export function mapCustomerProfile(profile: {
  id: string;
  tenantId: string;
  userId: string;
  firstPurchaseAt: Date;
  lastPurchaseAt: Date;
  purchaseCount: number;
  totalSpent: unknown;
  createdAt: Date;
  updatedAt: Date;
}): AudienceCustomerResponse {
  return {
    id: profile.id,
    tenantId: profile.tenantId,
    userId: profile.userId,
    firstPurchaseAt: profile.firstPurchaseAt,
    lastPurchaseAt: profile.lastPurchaseAt,
    purchaseCount: profile.purchaseCount,
    totalSpent: formatExactAmount(profile.totalSpent),
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

export function mapPurchaseHistoryItem(row: {
  id: string;
  tenantId: string;
  userId: string;
  orderId: string;
  sessionId: string;
  eventId: string;
  eventCategory: string;
  eventTitle: string;
  amount: unknown;
  purchasedAt: Date;
  createdAt: Date;
}): PurchaseHistoryItemResponse {
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    orderId: row.orderId,
    sessionId: row.sessionId,
    eventId: row.eventId,
    eventCategory: row.eventCategory,
    eventTitle: row.eventTitle,
    amount: formatExactAmount(row.amount),
    purchasedAt: row.purchasedAt,
    createdAt: row.createdAt,
  };
}

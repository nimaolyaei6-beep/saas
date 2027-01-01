import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  buildPaginationMeta,
  type PaginationMetaDto,
  type PaginationQueryDto,
} from '../common/dto/pagination-query.dto.js';
import { AppException } from '../common/exceptions/app.exception.js';
import {
  isForeignKeyConstraintError,
  isUniqueConstraintError,
} from '../common/utils/prisma-error.util.js';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateSegmentDto, UpdateSegmentDto } from './dto/segment.dto.js';
import { parseSegmentRules, type SegmentRules } from './segment-rules.js';

export interface SegmentResponse {
  id: string;
  tenantId: string;
  name: string;
  description: string | null;
  rules: SegmentRules;
  recipientCount?: number;
  createdAt: Date;
  updatedAt: Date;
}

function mapSegment(segment: {
  id: string;
  tenantId: string;
  name: string;
  description: string | null;
  rulesJson: unknown;
  createdAt: Date;
  updatedAt: Date;
}): SegmentResponse {
  return {
    id: segment.id,
    tenantId: segment.tenantId,
    name: segment.name,
    description: segment.description,
    rules: segment.rulesJson as SegmentRules,
    createdAt: segment.createdAt,
    updatedAt: segment.updatedAt,
  };
}

@Injectable()
export class SegmentsService {
  constructor(private readonly prisma: PrismaService) {}

  async listSegments(
    tenantId: string,
    query: PaginationQueryDto,
  ): Promise<{ items: SegmentResponse[]; meta: PaginationMetaDto }> {
    const skip = (query.page - 1) * query.limit;
    const [segments, total] = await this.prisma.$transaction([
      this.prisma.segment.findMany({
        where: { tenantId },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.segment.count({ where: { tenantId } }),
    ]);

    const recipientCountBySegmentId = new Map<string, number>();
    if (segments.length > 0) {
      const unionParts: Prisma.Sql[] = [];
      for (const segment of segments) {
        const parsed = parseSegmentRules(segment.rulesJson);
        if (!parsed.success) {
          recipientCountBySegmentId.set(segment.id, 0);
          continue;
        }
        const whereSql = this.buildSegmentWhereSql(tenantId, parsed.data);
        unionParts.push(Prisma.sql`
          SELECT ${segment.id}::uuid AS segment_id, COUNT(*)::bigint AS recipient_count
          FROM "audience_profiles" ap
          WHERE ${whereSql}
        `);
      }

      if (unionParts.length > 0) {
        const countRows = await this.prisma.$queryRaw<
          Array<{ segment_id: string; recipient_count: bigint | number | string }>
        >(Prisma.join(unionParts, ' UNION ALL '));
        for (const row of countRows) {
          recipientCountBySegmentId.set(row.segment_id, Number(row.recipient_count));
        }
      }
    }

    return {
      items: segments.map((segment) => ({
        ...mapSegment(segment),
        recipientCount: recipientCountBySegmentId.get(segment.id) ?? 0,
      })),
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async getSegmentRecipientCount(
    tenantId: string,
    segmentId: string,
  ): Promise<{ segmentId: string; recipientCount: number }> {
    const segment = await this.prisma.segment.findFirst({
      where: { id: segmentId, tenantId },
      select: { id: true, rulesJson: true },
    });
    if (!segment) {
      throw new AppException(
        ERROR_CODES.SEGMENT_NOT_FOUND,
        'Segment was not found in this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    const parsed = parseSegmentRules(segment.rulesJson);
    if (!parsed.success) {
      throw new AppException(
        ERROR_CODES.INVALID_SEGMENT_RULES,
        'Stored segment rules are invalid',
        HttpStatus.CONFLICT,
        parsed.issues,
      );
    }

    const whereSql = this.buildSegmentWhereSql(tenantId, parsed.data);
    const rows = await this.prisma.$queryRaw<
      Array<{ recipient_count: bigint | number | string }>
    >(Prisma.sql`
      SELECT COUNT(*)::bigint AS recipient_count
      FROM "audience_profiles" ap
      WHERE ${whereSql}
    `);

    return {
      segmentId: segment.id,
      recipientCount: rows.length > 0 ? Number(rows[0].recipient_count) : 0,
    };
  }

  async createSegment(
    tenantId: string,
    dto: CreateSegmentDto,
  ): Promise<SegmentResponse> {
    const validatedRules = parseSegmentRules(dto.rules);
    if (!validatedRules.success) {
      throw new AppException(
        ERROR_CODES.INVALID_SEGMENT_RULES,
        'Segment rules validation failed',
        HttpStatus.BAD_REQUEST,
        validatedRules.issues,
      );
    }

    const trimmedName = dto.name.trim();
    if (trimmedName.length === 0) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'Segment name must not be empty or whitespace-only',
        HttpStatus.BAD_REQUEST,
      );
    }

    try {
      const created = await this.prisma.segment.create({
        data: {
          tenantId,
          name: trimmedName,
          description: dto.description?.trim() ?? null,
          rulesJson: validatedRules.data as Prisma.InputJsonValue,
        },
      });
      return mapSegment(created);
    } catch (error) {
      if (isUniqueConstraintError(error, 'segments_tenant_name_key')) {
        throw new AppException(
          ERROR_CODES.SEGMENT_NAME_EXISTS,
          'A segment with this name already exists in this tenant',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async updateSegment(
    tenantId: string,
    segmentId: string,
    dto: UpdateSegmentDto,
  ): Promise<SegmentResponse> {
    const existing = await this.prisma.segment.findFirst({
      where: { id: segmentId, tenantId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppException(
        ERROR_CODES.SEGMENT_NOT_FOUND,
        'Segment was not found in this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    const data: Prisma.SegmentUpdateInput = {};
    if (dto.name !== undefined) {
      const trimmedName = dto.name.trim();
      if (trimmedName.length === 0) {
        throw new AppException(
          ERROR_CODES.VALIDATION_ERROR,
          'Segment name must not be empty or whitespace-only',
          HttpStatus.BAD_REQUEST,
        );
      }
      data.name = trimmedName;
    }
    if (dto.description !== undefined) {
      data.description = dto.description === null ? null : dto.description.trim();
    }
    if (dto.rules !== undefined) {
      const validatedRules = parseSegmentRules(dto.rules);
      if (!validatedRules.success) {
        throw new AppException(
          ERROR_CODES.INVALID_SEGMENT_RULES,
          'Segment rules validation failed',
          HttpStatus.BAD_REQUEST,
          validatedRules.issues,
        );
      }
      data.rulesJson = validatedRules.data as Prisma.InputJsonValue;
    }

    try {
      const updated = await this.prisma.segment.update({
        where: { id: segmentId },
        data,
      });
      return mapSegment(updated);
    } catch (error) {
      if (isUniqueConstraintError(error, 'segments_tenant_name_key')) {
        throw new AppException(
          ERROR_CODES.SEGMENT_NAME_EXISTS,
          'A segment with this name already exists in this tenant',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async deleteSegment(tenantId: string, segmentId: string): Promise<void> {
    const existing = await this.prisma.segment.findFirst({
      where: { id: segmentId, tenantId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppException(
        ERROR_CODES.SEGMENT_NOT_FOUND,
        'Segment was not found in this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    const campaignCount = await this.prisma.campaign.count({
      where: { tenantId, segmentId },
    });
    if (campaignCount > 0) {
      throw new AppException(
        ERROR_CODES.SEGMENT_IN_USE,
        'Segment cannot be deleted because it is referenced by existing campaigns',
        HttpStatus.CONFLICT,
      );
    }

    try {
      await this.prisma.segment.delete({ where: { id: segmentId } });
    } catch (error) {
      if (isForeignKeyConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.SEGMENT_IN_USE,
          'Segment cannot be deleted because it is referenced by existing campaigns',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  /**
   * Builds the tenant-isolated SQL predicate matching validated segment rules.
   * All criteria are combined with AND; eventCategories uses OR; minPurchaseCount
   * and minTotalSpent evaluate against the customer's total Tenant profile stats.
   */
  buildSegmentWhereSql(tenantId: string, rules: SegmentRules): Prisma.Sql {
    const conditions: Prisma.Sql[] = [
      Prisma.sql`ap."tenant_id" = ${tenantId}::uuid`,
    ];

    if (rules.city !== undefined) {
      const havingConditions: Prisma.Sql[] = [Prisma.sql`COUNT(*) >= 1`];
      if (rules.minPurchaseCount !== undefined) {
        havingConditions.push(Prisma.sql`COUNT(*) >= ${rules.minPurchaseCount}`);
      }
      if (rules.minTotalSpent !== undefined) {
        havingConditions.push(
          Prisma.sql`COALESCE(SUM(ph_city."amount"), 0) >= ${rules.minTotalSpent}::numeric(38, 0)`,
        );
      }
      if (rules.eventCategories !== undefined && rules.eventCategories.length > 0) {
        const categoryParams = rules.eventCategories.map((cat) => Prisma.sql`${cat}`);
        havingConditions.push(
          Prisma.sql`BOOL_OR(ph_city."event_category" IN (${Prisma.join(categoryParams)}))`,
        );
      }

      conditions.push(Prisma.sql`EXISTS (
        SELECT 1
        FROM "purchase_history" ph_city
        WHERE ph_city."tenant_id" = ${tenantId}::uuid
          AND ph_city."user_id" = ap."user_id"
          AND ph_city."city" = ${rules.city}
        GROUP BY ph_city."user_id"
        HAVING ${Prisma.join(havingConditions, ' AND ')}
      )`);
      return Prisma.join(conditions, ' AND ');
    }

    if (rules.minPurchaseCount !== undefined) {
      conditions.push(Prisma.sql`ap."purchase_count" >= ${rules.minPurchaseCount}`);
    }

    if (rules.minTotalSpent !== undefined) {
      conditions.push(
        Prisma.sql`ap."total_spent" >= ${rules.minTotalSpent}::numeric(38, 0)`,
      );
    }

    if (rules.eventCategories !== undefined && rules.eventCategories.length > 0) {
      const categoryParams = rules.eventCategories.map((cat) => Prisma.sql`${cat}`);
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1
        FROM "purchase_history" ph
        WHERE ph."tenant_id" = ${tenantId}::uuid
          AND ph."user_id" = ap."user_id"
          AND ph."event_category" IN (${Prisma.join(categoryParams)})
      )`);
    }

    return Prisma.join(conditions, ' AND ');
  }

  /**
   * Checks whether at least one tenant customer matches the segment rules without
   * loading all eligible user IDs into application memory.
   */
  async hasEligibleProfilesTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    rules: SegmentRules,
  ): Promise<boolean> {
    const whereSql = this.buildSegmentWhereSql(tenantId, rules);
    const rows = await tx.$queryRaw<Array<{ exists_flag: number }>>(Prisma.sql`
      SELECT 1 AS exists_flag
      FROM "audience_profiles" ap
      WHERE ${whereSql}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  /**
   * Atomically snapshots all eligible campaign recipients directly inside PostgreSQL
   * using INSERT ... SELECT with gen_random_uuid() for stable request_message_id values.
   * Avoids loading large recipient lists into Node.js memory and avoids parameter limits.
   */
  async snapshotCampaignRecipientsTx(
    tx: Prisma.TransactionClient,
    campaignId: string,
    tenantId: string,
    rules: SegmentRules,
    now: Date,
  ): Promise<number> {
    const whereSql = this.buildSegmentWhereSql(tenantId, rules);
    const inserted = await tx.$executeRaw(Prisma.sql`
      INSERT INTO "campaign_recipients" (
        "campaign_id",
        "user_id",
        "status",
        "created_at",
        "request_message_id",
        "request_publish_attempts",
        "request_next_publish_at"
      )
      SELECT
        ${campaignId}::uuid,
        ap."user_id",
        'PENDING'::"CampaignRecipientStatus",
        ${now}::timestamptz,
        gen_random_uuid(),
        0,
        ${now}::timestamptz
      FROM "audience_profiles" ap
      WHERE ${whereSql}
      ORDER BY ap."user_id" ASC
    `);
    return Number(inserted);
  }

  /**
   * Evaluates a validated tenant segment strictly inside the provided transaction.
   */
  async evaluateEligibleUserIdsTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    rules: SegmentRules,
  ): Promise<string[]> {
    const whereSql = this.buildSegmentWhereSql(tenantId, rules);
    const rows = await tx.$queryRaw<Array<{ user_id: string }>>(Prisma.sql`
      SELECT ap."user_id"
      FROM "audience_profiles" ap
      WHERE ${whereSql}
      ORDER BY ap."user_id" ASC
    `);

    return rows.map((row) => row.user_id);
  }
}

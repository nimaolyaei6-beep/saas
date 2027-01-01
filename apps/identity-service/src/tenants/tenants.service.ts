import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { isUniqueConstraintError } from '../common/utils/prisma-error.util.js';
import { PrismaService } from '../database/prisma.service.js';
import { SubscriptionsService } from '../subscriptions/subscriptions.service.js';
import {
  PlanStatus,
  SubscriptionStatus,
  TenantMemberRole,
  TenantStatus,
  type Prisma,
} from '../../generated/prisma/client.js';
import type { CreateTenantDto } from './dto/create-tenant.dto.js';
import type { ListTenantsQueryDto } from './dto/list-tenants-query.dto.js';
import type {
  MyTenantItemDto,
  PaginatedTenantsResponseDto,
  TenantResponseDto,
} from './dto/tenant-response.dto.js';
import type { UpdateTenantDto } from './dto/update-tenant.dto.js';
import {
  buildCollisionSlug,
  normalizeExplicitSlug,
  slugifyOrganizationName,
} from './slug.util.js';

@Injectable()
export class TenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionsService: SubscriptionsService,
  ) {}

  /**
   * Creates Tenant, OWNER membership, and initial ACTIVE Subscription inside ONE transaction.
   */
  async createTenant(userId: string, dto: CreateTenantDto): Promise<TenantResponseDto> {
    const hasExplicitSlug = Boolean(dto.slug && dto.slug.trim().length > 0);
    const trimmedName = dto.name.trim();
    const now = new Date();
    const endsAt = this.subscriptionsService.computeSubscriptionEndsAt(now);

    try {
      const tenant = await this.prisma.$transaction(async (tx) => {
        const plan = await tx.plan.findUnique({ where: { id: dto.planId } });
        if (!plan) {
          throw new AppException(
            ERROR_CODES.PLAN_NOT_FOUND,
            'Selected plan not found',
            HttpStatus.NOT_FOUND,
          );
        }
        if (plan.status !== PlanStatus.ACTIVE) {
          throw new AppException(
            ERROR_CODES.PLAN_INACTIVE,
            'Selected plan is inactive and cannot be used for a new tenant',
            HttpStatus.BAD_REQUEST,
          );
        }

        const slug = hasExplicitSlug
          ? normalizeExplicitSlug(dto.slug as string)
          : await this.generateUniqueSlug(tx, trimmedName);

        const createdTenant = await tx.tenant.create({
          data: {
            name: trimmedName,
            slug,
            status: TenantStatus.ACTIVE,
          },
        });

        await tx.tenantMember.create({
          data: {
            tenantId: createdTenant.id,
            userId,
            role: TenantMemberRole.OWNER,
          },
        });

        await tx.subscription.create({
          data: {
            tenantId: createdTenant.id,
            planId: plan.id,
            status: SubscriptionStatus.ACTIVE,
            startsAt: now,
            endsAt,
            priceAtPurchase: plan.price,
            planNameAtPurchase: plan.name,
            maxActiveEventsAtPurchase: plan.maxActiveEvents,
            maxCampaignsPerMonthAtPurchase: plan.maxCampaignsPerMonth,
          },
        });

        return createdTenant;
      });

      return tenant;
    } catch (error) {
      if (isUniqueConstraintError(error, 'slug')) {
        throw new AppException(
          ERROR_CODES.TENANT_SLUG_EXISTS,
          'A tenant with this slug already exists',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async listMyActiveTenants(userId: string): Promise<MyTenantItemDto[]> {
    const memberships = await this.prisma.tenantMember.findMany({
      where: {
        userId,
        tenant: {
          status: TenantStatus.ACTIVE,
        },
      },
      include: {
        tenant: true,
      },
      orderBy: [{ joinedAt: 'desc' }],
    });

    return memberships.map((membership) => ({
      id: membership.tenant.id,
      name: membership.tenant.name,
      slug: membership.tenant.slug,
      status: membership.tenant.status,
      createdAt: membership.tenant.createdAt,
      role: membership.role,
      joinedAt: membership.joinedAt,
    }));
  }

  async getTenantById(tenantId: string): Promise<TenantResponseDto> {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) {
      throw new AppException(
        ERROR_CODES.TENANT_NOT_FOUND,
        'Tenant not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return tenant;
  }

  async updateTenant(tenantId: string, dto: UpdateTenantDto): Promise<TenantResponseDto> {
    const data: Prisma.TenantUpdateInput = {};
    if (dto.name !== undefined) {
      data.name = dto.name.trim();
    }
    if (dto.slug !== undefined) {
      data.slug = normalizeExplicitSlug(dto.slug);
    }

    if (Object.keys(data).length === 0) {
      return this.getTenantById(tenantId);
    }

    try {
      return await this.prisma.tenant.update({
        where: { id: tenantId },
        data,
      });
    } catch (error) {
      if (isUniqueConstraintError(error, 'slug')) {
        throw new AppException(
          ERROR_CODES.TENANT_SLUG_EXISTS,
          'A tenant with this slug already exists',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async listAllTenantsAdmin(query: ListTenantsQueryDto): Promise<PaginatedTenantsResponseDto> {
    const where: Prisma.TenantWhereInput = query.status ? { status: query.status } : {};
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.tenant.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: [{ createdAt: 'desc' }],
      }),
      this.prisma.tenant.count({ where }),
    ]);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit) || 1,
      },
    };
  }

  async updateTenantStatus(
    tenantId: string,
    status: TenantStatus,
  ): Promise<TenantResponseDto> {
    const existing = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppException(
        ERROR_CODES.TENANT_NOT_FOUND,
        'Tenant not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // Never deletes or cancels memberships or subscription history on suspension
    return this.prisma.tenant.update({
      where: { id: tenantId },
      data: { status },
    });
  }

  private async generateUniqueSlug(
    tx: Prisma.TransactionClient,
    name: string,
  ): Promise<string> {
    const baseSlug = slugifyOrganizationName(name);
    let candidate = baseSlug;

    for (let attempt = 1; attempt <= 25; attempt++) {
      const existing = await tx.tenant.findUnique({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!existing) {
        return candidate;
      }
      candidate = buildCollisionSlug(baseSlug, attempt + 1);
    }

    return buildCollisionSlug(baseSlug, 999);
  }
}

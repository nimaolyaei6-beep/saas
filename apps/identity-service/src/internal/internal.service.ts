import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { evaluateSubscriptionEffectiveStatus } from '../subscriptions/subscriptions.service.js';
import {
  SubscriptionStatus,
  TenantStatus,
  UserStatus,
} from '../../generated/prisma/client.js';
import type { InternalTenantContextResponseDto } from './dto/internal-tenant-context-response.dto.js';

function emptyContext(
  tenantId: string,
  tenantStatus: TenantStatus,
): InternalTenantContextResponseDto {
  return {
    tenantId,
    tenantStatus,
    isMember: false,
    memberRole: null,
    subscriptionStatus: null,
    startsAt: null,
    endsAt: null,
    planId: null,
    planName: null,
    maxActiveEvents: null,
    maxCampaignsPerMonth: null,
  };
}

@Injectable()
export class InternalService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Resolves verified tenant membership, tenant status, and active subscription limits
   * for trusted backend microservices without granting direct DB access.
   */
  async getTenantContext(
    tenantId: string,
    userId: string,
  ): Promise<InternalTenantContextResponseDto> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, status: true },
    });

    if (!tenant) {
      throw new AppException(
        ERROR_CODES.TENANT_NOT_FOUND,
        'Tenant not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // Do not expose organizational or subscription data for suspended tenants
    if (tenant.status !== TenantStatus.ACTIVE) {
      return emptyContext(tenant.id, tenant.status);
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true },
    });

    if (!user || user.status !== UserStatus.ACTIVE) {
      return emptyContext(tenant.id, tenant.status);
    }

    const membership = await this.prisma.tenantMember.findUnique({
      where: {
        tenantId_userId: {
          tenantId: tenant.id,
          userId: user.id,
        },
      },
      select: { role: true },
    });

    if (!membership) {
      return emptyContext(tenant.id, tenant.status);
    }

    const now = new Date();
    const activeSubscription = await this.prisma.subscription.findFirst({
      where: {
        tenantId: tenant.id,
        status: SubscriptionStatus.ACTIVE,
      },
      orderBy: [{ startsAt: 'desc' }],
    });

    const subscription =
      activeSubscription ??
      (await this.prisma.subscription.findFirst({
        where: { tenantId: tenant.id },
        orderBy: [{ startsAt: 'desc' }],
      }));

    if (!subscription) {
      return {
        ...emptyContext(tenant.id, tenant.status),
        isMember: true,
        memberRole: membership.role,
      };
    }

    const { effectiveStatus } = evaluateSubscriptionEffectiveStatus(subscription, now);

    return {
      tenantId: tenant.id,
      tenantStatus: tenant.status,
      isMember: true,
      memberRole: membership.role,
      subscriptionStatus: effectiveStatus,
      startsAt: subscription.startsAt,
      endsAt: subscription.endsAt,
      planId: subscription.planId,
      planName: subscription.planNameAtPurchase,
      maxActiveEvents: subscription.maxActiveEventsAtPurchase,
      maxCampaignsPerMonth: subscription.maxCampaignsPerMonthAtPurchase,
    };
  }

  /**
   * Batch resolves minimal user display info ({ id, fullName }) for internal services.
   */
  async batchLookupUsers(userIds: readonly string[]): Promise<{
    users: Array<{ id: string; fullName: string }>;
  }> {
    const uniqueIds = Array.from(new Set(userIds.map((id) => id.trim()).filter(Boolean)));
    if (uniqueIds.length === 0) {
      return { users: [] };
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, fullName: true },
    });
    return { users };
  }
}

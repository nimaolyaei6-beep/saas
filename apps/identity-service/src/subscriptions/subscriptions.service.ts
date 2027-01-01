import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { isCheckConstraintError, isUniqueConstraintError } from '../common/utils/prisma-error.util.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { PrismaService } from '../database/prisma.service.js';
import { mapPlanToResponse } from '../plans/plans.service.js';
import {
  PlanStatus,
  SubscriptionStatus,
  type Plan,
  type Subscription,
} from '../../generated/prisma/client.js';
import type { CreateSubscriptionDto } from './dto/create-subscription.dto.js';
import type {
  SubscriptionResponseDto,
  TenantSubscriptionOverviewDto,
} from './dto/subscription-response.dto.js';

type SubscriptionWithPlan = Subscription & { plan: Plan };

export function evaluateSubscriptionEffectiveStatus(
  subscription: Pick<Subscription, 'status' | 'endsAt'>,
  now: Date = new Date(),
): { effectiveStatus: SubscriptionStatus; isCurrentlyValid: boolean } {
  if (subscription.status === SubscriptionStatus.ACTIVE && subscription.endsAt <= now) {
    return {
      effectiveStatus: SubscriptionStatus.EXPIRED,
      isCurrentlyValid: false,
    };
  }
  return {
    effectiveStatus: subscription.status,
    isCurrentlyValid:
      subscription.status === SubscriptionStatus.ACTIVE && subscription.endsAt > now,
  };
}

export function mapSubscriptionToResponse(
  subscription: SubscriptionWithPlan,
  now: Date = new Date(),
): SubscriptionResponseDto {
  const { effectiveStatus, isCurrentlyValid } = evaluateSubscriptionEffectiveStatus(
    subscription,
    now,
  );
  return {
    id: subscription.id,
    tenantId: subscription.tenantId,
    planId: subscription.planId,
    status: subscription.status,
    effectiveStatus,
    isCurrentlyValid,
    startsAt: subscription.startsAt,
    endsAt: subscription.endsAt,
    priceAtPurchase: subscription.priceAtPurchase.toFixed(2),
    planNameAtPurchase: subscription.planNameAtPurchase,
    maxActiveEventsAtPurchase: subscription.maxActiveEventsAtPurchase,
    maxCampaignsPerMonthAtPurchase: subscription.maxCampaignsPerMonthAtPurchase,
    plan: {
      ...mapPlanToResponse(subscription.plan),
      name: subscription.planNameAtPurchase,
      price: subscription.priceAtPurchase.toFixed(2),
      maxActiveEvents: subscription.maxActiveEventsAtPurchase,
      maxCampaignsPerMonth: subscription.maxCampaignsPerMonthAtPurchase,
    },
  };
}

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
  ) {}

  computeSubscriptionEndsAt(startsAt: Date): Date {
    const days = this.configService.get('DEFAULT_SUBSCRIPTION_DAYS', { infer: true });
    return new Date(startsAt.getTime() + days * 24 * 60 * 60 * 1000);
  }

  async getTenantSubscriptionOverview(
    tenantId: string,
  ): Promise<TenantSubscriptionOverviewDto> {
    const now = new Date();
    const subscriptions = await this.prisma.subscription.findMany({
      where: { tenantId },
      include: { plan: true },
      orderBy: [{ startsAt: 'desc' }],
    });

    const mapped = subscriptions.map((sub) => mapSubscriptionToResponse(sub, now));
    const current = mapped.find((sub) => sub.isCurrentlyValid) ?? null;

    return {
      current,
      history: mapped,
    };
  }

  /**
   * Creates a new subscription or renews an expired one inside a single DB transaction.
   * Preserves all historical records and relies on the partial unique index
   * `subscriptions_one_active_per_tenant` as the final concurrency guard.
   */
  async createOrRenewSubscription(
    tenantId: string,
    dto: CreateSubscriptionDto,
  ): Promise<SubscriptionResponseDto> {
    const now = new Date();
    const endsAt = this.computeSubscriptionEndsAt(now);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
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
            'Selected plan is inactive and cannot be used for new subscriptions',
            HttpStatus.BAD_REQUEST,
          );
        }

        // Expire any overdue ACTIVE subscription before checking for a valid one
        await tx.subscription.updateMany({
          where: {
            tenantId,
            status: SubscriptionStatus.ACTIVE,
            endsAt: { lte: now },
          },
          data: { status: SubscriptionStatus.EXPIRED },
        });

        const existingValid = await tx.subscription.findFirst({
          where: {
            tenantId,
            status: SubscriptionStatus.ACTIVE,
            endsAt: { gt: now },
          },
          select: { id: true },
        });

        if (existingValid) {
          throw new AppException(
            ERROR_CODES.ACTIVE_SUBSCRIPTION_EXISTS,
            'Tenant already has a valid active subscription',
            HttpStatus.CONFLICT,
          );
        }

        return tx.subscription.create({
          data: {
            tenantId,
            planId: plan.id,
            status: SubscriptionStatus.ACTIVE,
            startsAt: now,
            endsAt,
            priceAtPurchase: plan.price,
            planNameAtPurchase: plan.name,
            maxActiveEventsAtPurchase: plan.maxActiveEvents,
            maxCampaignsPerMonthAtPurchase: plan.maxCampaignsPerMonth,
          },
          include: { plan: true },
        });
      });

      return mapSubscriptionToResponse(created, now);
    } catch (error) {
      if (isUniqueConstraintError(error, 'subscriptions_one_active_per_tenant')) {
        throw new AppException(
          ERROR_CODES.ACTIVE_SUBSCRIPTION_EXISTS,
          'Tenant already has an active subscription (concurrent request conflict)',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error, 'subscriptions_valid_period')) {
        throw new AppException(
          ERROR_CODES.SUBSCRIPTION_INVALID_PERIOD,
          'Subscription end date must be after start date',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (isCheckConstraintError(error, 'subscriptions_price_nonnegative')) {
        throw new AppException(
          ERROR_CODES.SUBSCRIPTION_INVALID_PRICE,
          'Subscription price must be non-negative',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }
  }

  /**
   * Idempotent batch expiration used by the scheduled job and tests.
   */
  async expireOverdueSubscriptions(referenceTime: Date = new Date()): Promise<number> {
    const result = await this.prisma.subscription.updateMany({
      where: {
        status: SubscriptionStatus.ACTIVE,
        endsAt: { lte: referenceTime },
      },
      data: {
        status: SubscriptionStatus.EXPIRED,
      },
    });
    return result.count;
  }
}

import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import type { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { isCheckConstraintError, isUniqueConstraintError } from '../common/utils/prisma-error.util.js';
import { PrismaService } from '../database/prisma.service.js';
import { PlanStatus, Prisma, type Plan } from '../../generated/prisma/client.js';
import type { CreatePlanDto } from './dto/create-plan.dto.js';
import type { PaginatedPlansResponseDto, PlanResponseDto } from './dto/plan-response.dto.js';
import type { UpdatePlanDto } from './dto/update-plan.dto.js';

export function mapPlanToResponse(plan: Plan): PlanResponseDto {
  return {
    id: plan.id,
    name: plan.name,
    price: plan.price.toFixed(2),
    maxActiveEvents: plan.maxActiveEvents,
    maxCampaignsPerMonth: plan.maxCampaignsPerMonth,
    status: plan.status,
  };
}

@Injectable()
export class PlansService {
  constructor(private readonly prisma: PrismaService) {}

  async listActivePlans(): Promise<PlanResponseDto[]> {
    const plans = await this.prisma.plan.findMany({
      where: { status: PlanStatus.ACTIVE },
      orderBy: [{ price: 'asc' }, { name: 'asc' }],
    });
    return plans.map(mapPlanToResponse);
  }

  async listAllPlansPaginated(query: PaginationQueryDto): Promise<PaginatedPlansResponseDto> {
    const skip = (query.page - 1) * query.limit;
    const [plans, total] = await this.prisma.$transaction([
      this.prisma.plan.findMany({
        skip,
        take: query.limit,
        orderBy: [{ price: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.plan.count(),
    ]);

    return {
      items: plans.map(mapPlanToResponse),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit) || 1,
      },
    };
  }

  async createPlan(dto: CreatePlanDto): Promise<PlanResponseDto> {
    try {
      const plan = await this.prisma.plan.create({
        data: {
          name: dto.name.trim(),
          price: new Prisma.Decimal(dto.price),
          maxActiveEvents: dto.maxActiveEvents,
          maxCampaignsPerMonth: dto.maxCampaignsPerMonth,
          status: dto.status ?? PlanStatus.ACTIVE,
        },
      });
      return mapPlanToResponse(plan);
    } catch (error) {
      if (isUniqueConstraintError(error, 'name')) {
        throw new AppException(
          ERROR_CODES.PLAN_NAME_EXISTS,
          'A plan with this name already exists',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.PLAN_INVALID_VALUE,
          'Plan price and limits must be non-negative',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }
  }

  async updatePlan(planId: string, dto: UpdatePlanDto): Promise<PlanResponseDto> {
    const existing = await this.prisma.plan.findUnique({ where: { id: planId } });
    if (!existing) {
      throw new AppException(
        ERROR_CODES.PLAN_NOT_FOUND,
        'Plan not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const data: Prisma.PlanUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.price !== undefined) data.price = new Prisma.Decimal(dto.price);
    if (dto.maxActiveEvents !== undefined) data.maxActiveEvents = dto.maxActiveEvents;
    if (dto.maxCampaignsPerMonth !== undefined) {
      data.maxCampaignsPerMonth = dto.maxCampaignsPerMonth;
    }
    if (dto.status !== undefined) data.status = dto.status;

    try {
      // Setting a plan to INACTIVE never cancels existing ACTIVE subscriptions.
      const updated = await this.prisma.plan.update({
        where: { id: planId },
        data,
      });
      return mapPlanToResponse(updated);
    } catch (error) {
      if (isUniqueConstraintError(error, 'name')) {
        throw new AppException(
          ERROR_CODES.PLAN_NAME_EXISTS,
          'A plan with this name already exists',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.PLAN_INVALID_VALUE,
          'Plan price and limits must be non-negative',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }
  }
}

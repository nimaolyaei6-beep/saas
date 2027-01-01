import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PlanResponseDto } from '../../plans/dto/plan-response.dto.js';
import { SubscriptionStatus } from '../../../generated/prisma/client.js';

export class SubscriptionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  planId!: string;

  @ApiProperty({ enum: SubscriptionStatus })
  status!: SubscriptionStatus;

  @ApiProperty({
    enum: SubscriptionStatus,
    description: 'Effective status evaluated against current time (marks overdue ACTIVE as EXPIRED)',
  })
  effectiveStatus!: SubscriptionStatus;

  @ApiProperty({ example: true })
  isCurrentlyValid!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  startsAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  endsAt!: Date;

  @ApiProperty({ example: '990000.00' })
  priceAtPurchase!: string;

  @ApiProperty({ example: 'Pro' })
  planNameAtPurchase!: string;

  @ApiProperty({ example: 10 })
  maxActiveEventsAtPurchase!: number;

  @ApiProperty({ example: 20 })
  maxCampaignsPerMonthAtPurchase!: number;

  @ApiPropertyOptional({ type: PlanResponseDto })
  plan?: PlanResponseDto;
}

export class TenantSubscriptionOverviewDto {
  @ApiPropertyOptional({ type: SubscriptionResponseDto, nullable: true })
  current!: SubscriptionResponseDto | null;

  @ApiProperty({ type: [SubscriptionResponseDto] })
  history!: SubscriptionResponseDto[];
}

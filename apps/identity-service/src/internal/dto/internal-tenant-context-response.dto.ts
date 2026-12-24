import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  SubscriptionStatus,
  TenantMemberRole,
  TenantStatus,
} from '../../../generated/prisma/client.js';

export class InternalTenantContextResponseDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ enum: TenantStatus })
  tenantStatus!: TenantStatus;

  @ApiProperty({ example: true })
  isMember!: boolean;

  @ApiPropertyOptional({ enum: TenantMemberRole, nullable: true })
  memberRole!: TenantMemberRole | null;

  @ApiPropertyOptional({ enum: SubscriptionStatus, nullable: true })
  subscriptionStatus!: SubscriptionStatus | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  startsAt!: Date | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  endsAt!: Date | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  planId!: string | null;

  @ApiPropertyOptional({ example: 'Professional', nullable: true })
  planName!: string | null;

  @ApiPropertyOptional({ example: 20, nullable: true })
  maxActiveEvents!: number | null;

  @ApiPropertyOptional({ example: 50, nullable: true })
  maxCampaignsPerMonth!: number | null;
}

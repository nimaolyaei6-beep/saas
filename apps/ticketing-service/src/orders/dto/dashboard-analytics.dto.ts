import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID, Matches } from 'class-validator';

export enum DashboardGroupBy {
  DAY = 'DAY',
  WEEK = 'WEEK',
  MONTH = 'MONTH',
  YEAR = 'YEAR',
}

export class DashboardAnalyticsQueryDto {
  @ApiPropertyOptional({
    example: '2027-01-01',
    description: 'Inclusive start date (YYYY-MM-DD) in Asia/Tehran',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-31',
    description: 'Inclusive end date (YYYY-MM-DD) in Asia/Tehran',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional({ enum: DashboardGroupBy, default: DashboardGroupBy.DAY })
  @IsOptional()
  @IsEnum(DashboardGroupBy)
  groupBy?: DashboardGroupBy;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  eventId?: string;
}

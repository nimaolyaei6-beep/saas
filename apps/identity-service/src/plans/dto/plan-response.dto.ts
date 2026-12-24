import { ApiProperty } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../common/dto/pagination-query.dto.js';
import { PlanStatus } from '../../../generated/prisma/client.js';

export class PlanResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Basic' })
  name!: string;

  @ApiProperty({ example: '490000.00', description: 'Decimal(14,2) string representation' })
  price!: string;

  @ApiProperty({ example: 5 })
  maxActiveEvents!: number;

  @ApiProperty({ example: 10 })
  maxCampaignsPerMonth!: number;

  @ApiProperty({ enum: PlanStatus })
  status!: PlanStatus;
}

export class PaginatedPlansResponseDto {
  @ApiProperty({ type: [PlanResponseDto] })
  items!: PlanResponseDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}

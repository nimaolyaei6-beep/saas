import { ApiProperty } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../common/dto/pagination-query.dto.js';
import { TenantMemberRole, TenantStatus } from '../../../generated/prisma/client.js';

export class TenantResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Tehran Events' })
  name!: string;

  @ApiProperty({ example: 'tehran-events' })
  slug!: string;

  @ApiProperty({ enum: TenantStatus })
  status!: TenantStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class MyTenantItemDto extends TenantResponseDto {
  @ApiProperty({ enum: TenantMemberRole })
  role!: TenantMemberRole;

  @ApiProperty({ type: String, format: 'date-time' })
  joinedAt!: Date;
}

export class PaginatedTenantsResponseDto {
  @ApiProperty({ type: [TenantResponseDto] })
  items!: TenantResponseDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}

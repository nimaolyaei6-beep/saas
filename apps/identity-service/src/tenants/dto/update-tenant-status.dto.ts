import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { TenantStatus } from '../../../generated/prisma/client.js';

export class UpdateTenantStatusDto {
  @ApiProperty({ enum: TenantStatus, example: TenantStatus.SUSPENDED })
  @IsEnum(TenantStatus)
  status!: TenantStatus;
}

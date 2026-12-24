import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TenantMemberRole, UserStatus } from '../../../generated/prisma/client.js';

export class TenantMemberUserDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Sara Mohammadi' })
  fullName!: string;

  @ApiProperty({ example: '+989121112233' })
  phone!: string;

  @ApiPropertyOptional({ example: 'sara@example.com', nullable: true })
  email!: string | null;

  @ApiProperty({ enum: UserStatus })
  status!: UserStatus;
}

export class TenantMemberResponseDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ enum: TenantMemberRole })
  role!: TenantMemberRole;

  @ApiProperty({ type: String, format: 'date-time' })
  joinedAt!: Date;

  @ApiProperty({ type: TenantMemberUserDto })
  user!: TenantMemberUserDto;
}

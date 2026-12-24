import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SystemRole, UserStatus } from '../../../generated/prisma/client.js';

export class UserResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Ali Rezaei' })
  fullName!: string;

  @ApiProperty({ example: '+989123456789' })
  phone!: string;

  @ApiPropertyOptional({ example: 'ali@example.com', nullable: true })
  email!: string | null;

  @ApiProperty({ enum: SystemRole, example: SystemRole.USER })
  systemRole!: SystemRole;

  @ApiProperty({ enum: UserStatus, example: UserStatus.ACTIVE })
  status!: UserStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

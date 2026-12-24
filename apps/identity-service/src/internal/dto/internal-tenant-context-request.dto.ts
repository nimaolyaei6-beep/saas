import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class InternalTenantContextRequestDto {
  @ApiProperty({ format: 'uuid', description: 'User ID to verify membership and tenant context for' })
  @IsUUID('4')
  userId!: string;
}

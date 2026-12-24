import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class AddManagerDto {
  @ApiProperty({ format: 'uuid', description: 'ID of an existing ACTIVE user to assign as MANAGER' })
  @IsUUID('4')
  userId!: string;
}

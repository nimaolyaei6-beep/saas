import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class CreateSubscriptionDto {
  @ApiProperty({ format: 'uuid', description: 'ID of an ACTIVE plan to subscribe to' })
  @IsUUID('4')
  planId!: string;
}

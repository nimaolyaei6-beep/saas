import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateSegmentDto {
  @ApiProperty({ example: 'High-Value Theater Fans', maxLength: 150 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @ApiPropertyOptional({ example: 'Customers with 3+ purchases totaling >= 1,000,000' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiProperty({
    example: {
      eventCategories: ['THEATER', 'CONCERT'],
      minPurchaseCount: 3,
      minTotalSpent: '1000000',
    },
    description:
      'Allowed keys only: eventCategories, minPurchaseCount, minTotalSpent. Empty object {} matches all customers in the tenant.',
  })
  @IsObject()
  rules!: Record<string, unknown>;
}

export class UpdateSegmentDto {
  @ApiPropertyOptional({ example: 'Updated Segment Name', maxLength: 150 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({
    example: { eventCategories: ['COMEDY'] },
  })
  @IsOptional()
  @IsObject()
  rules?: Record<string, unknown>;
}

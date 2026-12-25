import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsUUID, Matches } from 'class-validator';
import { IsOptionalNotNull } from '../../common/decorators/is-optional-not-null.decorator.js';

const DATE_YYYY_MM_DD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const NON_NEGATIVE_BIGINT_STRING_REGEX = /^\d+$/;

export class CreateSessionDto {
  @ApiProperty({ format: 'uuid', description: 'Active catalog venue or tenant-owned venue ID' })
  @IsUUID('4')
  venueId!: string;

  @ApiProperty({ format: 'uuid', description: 'Active predefined system TimeSlot ID' })
  @IsUUID('4')
  timeSlotId!: string;

  @ApiProperty({ example: '2026-12-30', description: 'Calendar date (YYYY-MM-DD)' })
  @IsString()
  @Matches(DATE_YYYY_MM_DD_REGEX, { message: 'sessionDate must be in YYYY-MM-DD format' })
  sessionDate!: string;

  @ApiProperty({
    example: '250000',
    description: 'Non-negative integer base ticket price encoded as a decimal string (BIGINT)',
  })
  @IsString()
  @Matches(NON_NEGATIVE_BIGINT_STRING_REGEX, {
    message: 'ticketPrice must be a non-negative integer decimal string',
  })
  ticketPrice!: string;
}

export class UpdateSessionDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptionalNotNull()
  @IsUUID('4')
  venueId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptionalNotNull()
  @IsUUID('4')
  timeSlotId?: string;

  @ApiPropertyOptional({ example: '2026-12-30' })
  @IsOptionalNotNull()
  @IsString()
  @Matches(DATE_YYYY_MM_DD_REGEX, { message: 'sessionDate must be in YYYY-MM-DD format' })
  sessionDate?: string;

  @ApiPropertyOptional({
    example: '300000',
    description: 'Non-negative integer base ticket price encoded as a decimal string (BIGINT)',
  })
  @IsOptionalNotNull()
  @IsString()
  @Matches(NON_NEGATIVE_BIGINT_STRING_REGEX, {
    message: 'ticketPrice must be a non-negative integer decimal string',
  })
  ticketPrice?: string;
}

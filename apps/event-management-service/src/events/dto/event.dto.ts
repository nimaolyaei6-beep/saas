import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  EVENT_CATEGORIES,
  type EventCategory,
} from '../../common/constants/event-categories.js';
import { IsOptionalNotNull } from '../../common/decorators/is-optional-not-null.decorator.js';

export class CreateEventDto {
  @ApiProperty({ maxLength: 200, example: 'Tehran Jazz Night' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptionalNotNull()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiProperty({ enum: EVENT_CATEGORIES, example: 'CONCERT' })
  @IsString()
  @IsIn(EVENT_CATEGORIES, {
    message: `category must be one of: ${EVENT_CATEGORIES.join(', ')}`,
  })
  category!: EventCategory;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  salesStartAt?: string | null;
}

export class UpdateEventDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 4000, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @ApiPropertyOptional({ enum: EVENT_CATEGORIES })
  @IsOptionalNotNull()
  @IsString()
  @IsIn(EVENT_CATEGORIES, {
    message: `category must be one of: ${EVENT_CATEGORIES.join(', ')}`,
  })
  category?: EventCategory;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  salesStartAt?: string | null;
}

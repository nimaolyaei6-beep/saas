import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  EVENT_CATEGORIES,
  type EventCategory,
} from '../../common/constants/event-categories.js';

export class CreateEventDto {
  @ApiProperty({ maxLength: 200, example: 'Tehran Jazz Night' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiProperty({ enum: EVENT_CATEGORIES, example: 'CONCERT' })
  @IsString()
  @IsIn(EVENT_CATEGORIES, {
    message: `category must be one of: ${EVENT_CATEGORIES.join(', ')}`,
  })
  category!: EventCategory;
}

export class UpdateEventDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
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
  @IsOptional()
  @IsString()
  @IsIn(EVENT_CATEGORIES, {
    message: `category must be one of: ${EVENT_CATEGORIES.join(', ')}`,
  })
  category?: EventCategory;
}

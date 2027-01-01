import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { EVENT_CATEGORIES } from '../../common/constants/event-categories.js';

const STRICT_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidCalendarDateString(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const match = STRICT_DATE_ONLY_REGEX.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

@ValidatorConstraint({ name: 'isValidCalendarDate', async: false })
class IsValidCalendarDateConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidCalendarDateString(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a valid calendar date in YYYY-MM-DD format`;
  }
}

export class PublicEventQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ enum: EVENT_CATEGORIES })
  @IsOptional()
  @IsIn(EVENT_CATEGORIES)
  category?: string;

  @ApiPropertyOptional({ description: 'Search by event title' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(150)
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by venue city of scheduled sessions' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({
    example: '2027-01-05',
    description: 'Inclusive start session date filter (YYYY-MM-DD)',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(STRICT_DATE_ONLY_REGEX, {
    message: 'fromDate must be in YYYY-MM-DD format',
  })
  @Validate(IsValidCalendarDateConstraint)
  fromDate?: string;

  @ApiPropertyOptional({
    example: '2027-01-20',
    description: 'Inclusive end session date filter (YYYY-MM-DD)',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(STRICT_DATE_ONLY_REGEX, {
    message: 'toDate must be in YYYY-MM-DD format',
  })
  @Validate(IsValidCalendarDateConstraint)
  toDate?: string;
}

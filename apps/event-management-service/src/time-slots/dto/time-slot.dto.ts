import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsString, Matches } from 'class-validator';
import { IsOptionalNotNull } from '../../common/decorators/is-optional-not-null.decorator.js';
import { STRICT_TIME_HH_MM_PATTERN } from '../../common/utils/time-format.util.js';

export class CreateTimeSlotDto {
  @ApiProperty({ example: '14:00', description: 'Daily start time (HH:mm, 24-hour)' })
  @IsString()
  @Matches(STRICT_TIME_HH_MM_PATTERN, {
    message: 'startsAt must be in strict HH:mm format (24-hour)',
  })
  startsAt!: string;

  @ApiProperty({ example: '16:00', description: 'Daily end time (HH:mm, 24-hour)' })
  @IsString()
  @Matches(STRICT_TIME_HH_MM_PATTERN, {
    message: 'endsAt must be in strict HH:mm format (24-hour)',
  })
  endsAt!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptionalNotNull()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateTimeSlotDto {
  @ApiPropertyOptional({ example: '14:00', description: 'Daily start time (HH:mm, 24-hour)' })
  @IsOptionalNotNull()
  @IsString()
  @Matches(STRICT_TIME_HH_MM_PATTERN, {
    message: 'startsAt must be in strict HH:mm format (24-hour)',
  })
  startsAt?: string;

  @ApiPropertyOptional({ example: '16:00', description: 'Daily end time (HH:mm, 24-hour)' })
  @IsOptionalNotNull()
  @IsString()
  @Matches(STRICT_TIME_HH_MM_PATTERN, {
    message: 'endsAt must be in strict HH:mm format (24-hour)',
  })
  endsAt?: string;

  @ApiPropertyOptional()
  @IsOptionalNotNull()
  @IsBoolean()
  isActive?: boolean;
}

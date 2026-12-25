import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsString, Matches } from 'class-validator';
import { IsOptionalNotNull } from '../../common/decorators/is-optional-not-null.decorator.js';

const TIME_HH_MM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

export class CreateTimeSlotDto {
  @ApiProperty({ example: '14:00', description: 'Daily start time (HH:mm or HH:mm:ss)' })
  @IsString()
  @Matches(TIME_HH_MM_REGEX, { message: 'startsAt must be in HH:mm or HH:mm:ss format' })
  startsAt!: string;

  @ApiProperty({ example: '16:00', description: 'Daily end time (HH:mm or HH:mm:ss)' })
  @IsString()
  @Matches(TIME_HH_MM_REGEX, { message: 'endsAt must be in HH:mm or HH:mm:ss format' })
  endsAt!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptionalNotNull()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateTimeSlotDto {
  @ApiPropertyOptional({ example: '14:00', description: 'Daily start time (HH:mm or HH:mm:ss)' })
  @IsOptionalNotNull()
  @IsString()
  @Matches(TIME_HH_MM_REGEX, { message: 'startsAt must be in HH:mm or HH:mm:ss format' })
  startsAt?: string;

  @ApiPropertyOptional({ example: '16:00', description: 'Daily end time (HH:mm or HH:mm:ss)' })
  @IsOptionalNotNull()
  @IsString()
  @Matches(TIME_HH_MM_REGEX, { message: 'endsAt must be in HH:mm or HH:mm:ss format' })
  endsAt?: string;

  @ApiPropertyOptional()
  @IsOptionalNotNull()
  @IsBoolean()
  isActive?: boolean;
}

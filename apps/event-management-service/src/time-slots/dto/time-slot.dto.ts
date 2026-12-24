import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Matches } from 'class-validator';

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
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateTimeSlotDto {
  @ApiPropertyOptional({ example: '14:00', description: 'Daily start time (HH:mm or HH:mm:ss)' })
  @IsOptional()
  @IsString()
  @Matches(TIME_HH_MM_REGEX, { message: 'startsAt must be in HH:mm or HH:mm:ss format' })
  startsAt?: string;

  @ApiPropertyOptional({ example: '16:00', description: 'Daily end time (HH:mm or HH:mm:ss)' })
  @IsOptional()
  @IsString()
  @Matches(TIME_HH_MM_REGEX, { message: 'endsAt must be in HH:mm or HH:mm:ss format' })
  endsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

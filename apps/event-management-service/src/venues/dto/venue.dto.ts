import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_SEATS_PER_SESSION } from '../../common/constants/inventory-limits.js';
import { IsOptionalNotNull } from '../../common/decorators/is-optional-not-null.decorator.js';

export const MAX_PG_INTEGER = 2_147_483_647;

export class CreateVenueDto {
  @ApiProperty({ maxLength: 150, example: 'Grand Hall' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @ApiProperty({ maxLength: 100, example: 'Tehran' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  city!: string;

  @ApiProperty({ maxLength: 500, example: 'Valiasr St, No. 120' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  address!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptionalNotNull()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

export class UpdateVenueDto {
  @ApiPropertyOptional({ maxLength: 150 })
  @IsOptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ description: 'Set false to archive the venue' })
  @IsOptionalNotNull()
  @IsBoolean()
  isActive?: boolean;
}

export class SeatInputDto {
  @ApiProperty({ maxLength: 20, example: 'A' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  rowLabel!: string;

  @ApiProperty({ minimum: 1, maximum: MAX_PG_INTEGER, example: 1 })
  @IsInt()
  @Min(1)
  @Max(MAX_PG_INTEGER)
  seatNumber!: number;
}

export class ReplaceSeatsDto {
  @ApiProperty({
    type: [SeatInputDto],
    maxItems: MAX_SEATS_PER_SESSION,
    description: `Maximum ${MAX_SEATS_PER_SESSION} physical seats per venue to match Ticketing inventory limits.`,
  })
  @IsArray()
  @ArrayMaxSize(MAX_SEATS_PER_SESSION, {
    message: `A venue cannot have more than ${MAX_SEATS_PER_SESSION} seats`,
  })
  @ValidateNested({ each: true })
  @Type(() => SeatInputDto)
  @ArrayUnique((seat: SeatInputDto) =>
    typeof seat?.rowLabel === 'string'
      ? `${seat.rowLabel.trim().toUpperCase()}::${seat.seatNumber}`
      : seat,
  )
  seats!: SeatInputDto[];
}

export class CatalogVenueQueryDto {
  @ApiPropertyOptional({ maxLength: 100, description: 'Filter active catalog venues by city' })
  @IsOptionalNotNull()
  @IsString()
  @MaxLength(100)
  city?: string;
}

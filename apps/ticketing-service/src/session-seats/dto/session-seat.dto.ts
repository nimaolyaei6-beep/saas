import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SeatSnapshotDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  seatId!: string;

  @ApiProperty({ example: 'A', maxLength: 20 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  rowLabel!: string;

  @ApiProperty({ example: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  seatNumber!: number;
}

export class SessionInventoryItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  sessionId!: string;

  @ApiProperty({ type: [SeatSnapshotDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ArrayUnique((seat: SeatSnapshotDto) => seat?.seatId)
  @ValidateNested({ each: true })
  @Type(() => SeatSnapshotDto)
  seats!: SeatSnapshotDto[];
}

export class SyncInventoryDto {
  @ApiProperty({ type: [SessionInventoryItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique((item: SessionInventoryItemDto) => item?.sessionId)
  @ValidateNested({ each: true })
  @Type(() => SessionInventoryItemDto)
  sessions!: SessionInventoryItemDto[];
}

export class CloseSalesSessionItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  sessionId!: string;

  @ApiPropertyOptional({ type: [SeatSnapshotDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @ArrayUnique((seat: SeatSnapshotDto) => seat?.seatId)
  @ValidateNested({ each: true })
  @Type(() => SeatSnapshotDto)
  seats?: SeatSnapshotDto[];
}

export class CloseSalesDto {
  @ApiProperty({ type: [CloseSalesSessionItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique((item: CloseSalesSessionItemDto) => item?.sessionId)
  @ValidateNested({ each: true })
  @Type(() => CloseSalesSessionItemDto)
  sessions!: CloseSalesSessionItemDto[];

  @ApiPropertyOptional({ example: 'SESSION_SALES_CLOSED', maxLength: 200 })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reason?: string;
}

export class RetireInventoryDto {
  @ApiPropertyOptional({ type: [SeatSnapshotDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @ArrayUnique((seat: SeatSnapshotDto) => seat?.seatId)
  @ValidateNested({ each: true })
  @Type(() => SeatSnapshotDto)
  seats?: SeatSnapshotDto[];

  @ApiPropertyOptional({ example: 'SESSION_NOT_COMMITTED', maxLength: 200 })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reason?: string;
}

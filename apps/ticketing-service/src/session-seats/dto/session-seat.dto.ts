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
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Shared inventory, batching, and JSON body limits aligned with Event Management.
 *
 * Worst-case serialized JSON size calculations:
 * - Single SeatSnapshotDto: ~170 bytes worst case (20 UTF-8 chars max in rowLabel).
 * - Single batch (<= 200 sessions AND <= 50,000 total seats): ~8.51 MB worst case.
 * - Explicit finite body-parser limit: 10mb (safe headroom over 8.51 MB).
 */
export const MAX_SEATS_PER_SESSION = 5_000;
export const MAX_SESSIONS_PER_SYNC_BATCH = 200;
export const MAX_SESSIONS_PER_CLOSE_BATCH = 200;
export const MAX_TOTAL_SEATS_PER_BATCH = 50_000;
export const MAX_PG_INTEGER = 2_147_483_647;
export const TICKETING_JSON_BODY_LIMIT = '10mb';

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

  @ApiProperty({ example: 1, minimum: 1, maximum: MAX_PG_INTEGER })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PG_INTEGER)
  seatNumber!: number;
}

export class SessionInventoryItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  sessionId!: string;

  @ApiProperty({ type: [SeatSnapshotDto], maxItems: MAX_SEATS_PER_SESSION })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SEATS_PER_SESSION)
  @ArrayUnique((seat: SeatSnapshotDto) => seat?.seatId)
  @ValidateNested({ each: true })
  @Type(() => SeatSnapshotDto)
  seats!: SeatSnapshotDto[];
}

export class SyncInventoryDto {
  @ApiProperty({ type: [SessionInventoryItemDto], maxItems: MAX_SESSIONS_PER_SYNC_BATCH })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SESSIONS_PER_SYNC_BATCH)
  @ArrayUnique((item: SessionInventoryItemDto) => item?.sessionId)
  @ValidateNested({ each: true })
  @Type(() => SessionInventoryItemDto)
  sessions!: SessionInventoryItemDto[];
}

export class CloseSalesSessionItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  sessionId!: string;

  @ApiPropertyOptional({ type: [SeatSnapshotDto], maxItems: MAX_SEATS_PER_SESSION })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SEATS_PER_SESSION)
  @ArrayUnique((seat: SeatSnapshotDto) => seat?.seatId)
  @ValidateNested({ each: true })
  @Type(() => SeatSnapshotDto)
  seats?: SeatSnapshotDto[];
}

export class CloseSalesDto {
  @ApiProperty({ type: [CloseSalesSessionItemDto], maxItems: MAX_SESSIONS_PER_CLOSE_BATCH })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SESSIONS_PER_CLOSE_BATCH)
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
  @ApiPropertyOptional({ type: [SeatSnapshotDto], maxItems: MAX_SEATS_PER_SESSION })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SEATS_PER_SESSION)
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

export class SessionInventorySummaryBatchRequestDto {
  @ApiProperty({ type: [String], format: 'uuid', maxItems: 200 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  sessionIds!: string[];
}

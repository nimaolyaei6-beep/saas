import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsUUID } from 'class-validator';

export class InternalUsersBatchLookupRequestDto {
  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  userIds!: string[];
}

export class InternalUserDisplayItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Ali Rezaei' })
  fullName!: string;
}

export class InternalUsersBatchLookupResponseDto {
  @ApiProperty({ type: [InternalUserDisplayItemDto] })
  users!: InternalUserDisplayItemDto[];
}

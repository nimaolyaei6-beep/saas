import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { CampaignChannel } from '../../../generated/prisma/client.js';

const trimIfString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateCampaignDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  segmentId!: string;

  @ApiProperty({ example: 'Summer Concert Early Access', maxLength: 255 })
  @Transform(trimIfString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title!: string;

  @ApiProperty({ example: 'Tickets for our upcoming summer concert are now open!' })
  @Transform(trimIfString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  message!: string;

  @ApiProperty({ enum: CampaignChannel, example: CampaignChannel.IN_APP })
  @IsEnum(CampaignChannel)
  channel!: CampaignChannel;
}

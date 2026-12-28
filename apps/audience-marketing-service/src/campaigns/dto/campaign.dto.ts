import { ApiProperty } from '@nestjs/swagger';
import {
  IsEnum,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { CampaignChannel } from '../../../generated/prisma/client.js';

export class CreateCampaignDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  segmentId!: string;

  @ApiProperty({ example: 'Summer Concert Early Access', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title!: string;

  @ApiProperty({ example: 'Tickets for our upcoming summer concert are now open!' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  message!: string;

  @ApiProperty({ enum: CampaignChannel, example: CampaignChannel.IN_APP })
  @IsEnum(CampaignChannel)
  channel!: CampaignChannel;
}

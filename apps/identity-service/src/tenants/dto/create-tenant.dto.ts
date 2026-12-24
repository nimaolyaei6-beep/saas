import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class CreateTenantDto {
  @ApiProperty({ example: 'موسسه رویداد تهران', maxLength: 150 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @ApiPropertyOptional({
    example: 'tehran-events',
    maxLength: 180,
    description: 'Optional URL-friendly unique slug. Automatically generated from name when omitted.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(180)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'slug must contain only lowercase letters, numbers, and single hyphens',
  })
  slug?: string;

  @ApiProperty({ format: 'uuid', description: 'ID of an ACTIVE subscription plan' })
  @IsUUID('4')
  planId!: string;
}

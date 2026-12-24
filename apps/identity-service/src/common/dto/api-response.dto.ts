import { ApiProperty } from '@nestjs/swagger';

export class ApiSuccessEnvelopeDto<T = unknown> {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  data!: T;

  @ApiProperty({ example: 'Operation completed successfully' })
  message!: string;
}

export class ApiErrorDetailDto {
  @ApiProperty({ example: 'TENANT_NOT_FOUND' })
  code!: string;

  @ApiProperty({ example: 'Tenant not found' })
  message!: string;
}

export class ApiErrorEnvelopeDto {
  @ApiProperty({ example: false })
  success!: boolean;

  @ApiProperty({ type: ApiErrorDetailDto })
  error!: ApiErrorDetailDto;

  @ApiProperty({ example: '2026-12-23T12:00:00.000Z' })
  timestamp!: string;

  @ApiProperty({ example: '/api/v1/tenants/...' })
  path!: string;
}

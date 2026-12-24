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
  @ApiProperty({ example: 'ERROR_CODE' })
  code!: string;

  @ApiProperty({ example: 'A human-readable error message' })
  message!: string;
}

export class ApiErrorEnvelopeDto {
  @ApiProperty({ example: false })
  success!: boolean;

  @ApiProperty({ type: ApiErrorDetailDto })
  error!: ApiErrorDetailDto;

  @ApiProperty({ example: '2026-12-24T12:00:00.000Z' })
  timestamp!: string;

  @ApiProperty({ example: '/api/v1/...' })
  path!: string;
}

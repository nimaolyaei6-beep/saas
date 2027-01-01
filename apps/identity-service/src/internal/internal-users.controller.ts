import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import {
  InternalUsersBatchLookupRequestDto,
  InternalUsersBatchLookupResponseDto,
} from './dto/internal-users-batch-lookup.dto.js';
import { InternalServiceKeyGuard } from './guards/internal-service-key.guard.js';
import { InternalService } from './internal.service.js';

@ApiTags('Internal (Service-to-Service)')
@ApiSecurity('internal-service-key')
@Public()
@UseGuards(InternalServiceKeyGuard)
@Controller('internal/users')
export class InternalUsersController {
  constructor(private readonly internalService: InternalService) {}

  @Post('batch-lookup')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Users resolved successfully')
  @ApiOperation({
    summary:
      'Internal service-to-service batch lookup returning only { id, fullName }. Must NOT be exposed through public API Gateway.',
  })
  @ApiOkResponse({ type: InternalUsersBatchLookupResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  async batchLookup(
    @Body() dto: InternalUsersBatchLookupRequestDto,
  ): Promise<InternalUsersBatchLookupResponseDto> {
    return this.internalService.batchLookupUsers(dto.userIds);
  }
}

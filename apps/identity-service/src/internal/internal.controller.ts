import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { InternalTenantContextRequestDto } from './dto/internal-tenant-context-request.dto.js';
import { InternalTenantContextResponseDto } from './dto/internal-tenant-context-response.dto.js';
import { InternalServiceKeyGuard } from './guards/internal-service-key.guard.js';
import { InternalService } from './internal.service.js';

@ApiTags('Internal (Service-to-Service)')
@ApiSecurity('internal-service-key')
@Public()
@UseGuards(InternalServiceKeyGuard)
@Controller('internal/tenants')
export class InternalController {
  constructor(private readonly internalService: InternalService) {}

  @Post(':tenantId/context')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Tenant context resolved successfully')
  @ApiOperation({
    summary:
      'Internal service-to-service endpoint to verify tenant status, user membership, role, and active subscription limits. Must NOT be exposed through public API Gateway.',
  })
  @ApiOkResponse({ type: InternalTenantContextResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async getTenantContext(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Body() dto: InternalTenantContextRequestDto,
  ): Promise<InternalTenantContextResponseDto> {
    return this.internalService.getTenantContext(tenantId, dto.userId);
  }
}

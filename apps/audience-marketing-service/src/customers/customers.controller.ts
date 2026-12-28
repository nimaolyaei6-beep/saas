import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { CustomersService } from './customers.service.js';

@ApiTags('Audience CRM')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId/audience/customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Get()
  @ResponseMessage('Audience customers retrieved successfully')
  @ApiOperation({
    summary: 'List tenant CRM customer profiles (paginated, OWNER/MANAGER only)',
    description:
      'Returns aggregated purchase stats scoped by tenantId. Optional fullName/phone enrichment from Identity Service is omitted because Identity does not currently expose an internal user-lookup endpoint.',
  })
  @ApiOkResponse({ description: 'Paginated list of audience customer profiles' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  listCustomers(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.customersService.listCustomers(tenantId, query);
  }

  @Get(':userId')
  @ResponseMessage('Audience customer retrieved successfully')
  @ApiOperation({ summary: 'Get a single customer profile within the tenant' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  getCustomer(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
  ) {
    return this.customersService.getCustomer(tenantId, userId);
  }

  @Get(':userId/purchases')
  @ResponseMessage('Customer purchase history retrieved successfully')
  @ApiOperation({ summary: 'List paginated purchase history for a customer within the tenant' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  listCustomerPurchases(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.customersService.listCustomerPurchases(tenantId, userId, query);
  }
}

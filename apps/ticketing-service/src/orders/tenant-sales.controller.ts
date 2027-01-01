import {
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { DashboardAnalyticsService } from './dashboard-analytics.service.js';
import { DashboardAnalyticsQueryDto } from './dto/dashboard-analytics.dto.js';
import { OrderListQueryDto } from './dto/order.dto.js';
import { OrdersService } from './orders.service.js';

@ApiTags('Tenant Sales')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId')
export class TenantSalesController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly dashboardAnalyticsService: DashboardAnalyticsService,
  ) {}

  @Get('analytics/dashboard')
  @ResponseMessage('Tenant dashboard analytics retrieved successfully')
  @ApiOperation({ summary: 'Get revenue, capacity, city, and event analytics for a tenant' })
  getDashboardAnalytics(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Query() query: DashboardAnalyticsQueryDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.dashboardAnalyticsService.getDashboardAnalytics(
      tenantId,
      query,
      authorization,
    );
  }

  @Get('orders')
  @ResponseMessage('Tenant orders retrieved successfully')
  @ApiOperation({ summary: 'List paginated orders scoped to an authorized tenant' })
  listTenantOrders(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Query() query: OrderListQueryDto,
  ) {
    return this.ordersService.listTenantOrders(tenantId, query);
  }

  @Get('orders/:orderId')
  @ResponseMessage('Tenant order retrieved successfully')
  @ApiOperation({ summary: 'Get order detail scoped to an authorized tenant' })
  getTenantOrderDetail(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('orderId', new ParseUUIDPipe({ version: '4' })) orderId: string,
  ) {
    return this.ordersService.getTenantOrderDetail(tenantId, orderId);
  }

  @Get('sessions/:sessionId/sales-summary')
  @ResponseMessage('Session sales summary retrieved successfully')
  @ApiOperation({ summary: 'Get aggregated paid sales summary for a tenant session' })
  getSessionSalesSummary(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.ordersService.getTenantSessionSalesSummary(tenantId, sessionId);
  }
}

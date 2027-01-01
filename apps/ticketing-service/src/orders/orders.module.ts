import { Module } from '@nestjs/common';
import { DashboardAnalyticsService } from './dashboard-analytics.service.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { TenantSalesController } from './tenant-sales.controller.js';

@Module({
  controllers: [OrdersController, TenantSalesController],
  providers: [OrdersService, DashboardAnalyticsService],
  exports: [OrdersService, DashboardAnalyticsService],
})
export class OrdersModule {}

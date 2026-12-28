import { Module } from '@nestjs/common';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { TenantSalesController } from './tenant-sales.controller.js';

@Module({
  controllers: [OrdersController, TenantSalesController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}

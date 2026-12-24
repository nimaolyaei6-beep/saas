import { Module } from '@nestjs/common';
import {
  AdminTimeSlotsController,
  TenantTimeSlotsController,
} from './time-slots.controller.js';
import { TimeSlotsService } from './time-slots.service.js';

@Module({
  controllers: [TenantTimeSlotsController, AdminTimeSlotsController],
  providers: [TimeSlotsService],
  exports: [TimeSlotsService],
})
export class TimeSlotsModule {}

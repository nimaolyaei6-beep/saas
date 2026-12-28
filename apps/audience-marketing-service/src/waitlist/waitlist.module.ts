import { Module } from '@nestjs/common';
import {
  TenantWaitlistController,
  WaitlistController,
} from './waitlist.controller.js';
import { WaitlistService } from './waitlist.service.js';

@Module({
  controllers: [WaitlistController, TenantWaitlistController],
  providers: [WaitlistService],
  exports: [WaitlistService],
})
export class WaitlistModule {}

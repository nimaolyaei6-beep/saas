import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { SmsMockAdapter } from './sms-mock.adapter.js';

@Module({
  controllers: [NotificationsController],
  providers: [SmsMockAdapter, NotificationsService],
  exports: [SmsMockAdapter, NotificationsService],
})
export class NotificationsModule {}

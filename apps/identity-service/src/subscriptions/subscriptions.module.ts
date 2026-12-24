import { Module } from '@nestjs/common';
import { SubscriptionExpirationService } from './subscription-expiration.service.js';
import { SubscriptionsController } from './subscriptions.controller.js';
import { SubscriptionsService } from './subscriptions.service.js';

@Module({
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService, SubscriptionExpirationService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}

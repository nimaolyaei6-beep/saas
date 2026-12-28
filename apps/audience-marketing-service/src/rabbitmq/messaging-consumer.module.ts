import { Module } from '@nestjs/common';
import { CampaignsModule } from '../campaigns/campaigns.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { AudienceMessagingConsumerService } from './audience-messaging.consumer.js';

@Module({
  imports: [CustomersModule, CampaignsModule],
  providers: [AudienceMessagingConsumerService],
  exports: [AudienceMessagingConsumerService],
})
export class MessagingConsumerModule {}

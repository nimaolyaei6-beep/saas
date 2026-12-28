import { Module } from '@nestjs/common';
import { CampaignOutboxPublisherService } from './campaign-outbox-publisher.service.js';

@Module({
  providers: [CampaignOutboxPublisherService],
  exports: [CampaignOutboxPublisherService],
})
export class CampaignOutboxModule {}

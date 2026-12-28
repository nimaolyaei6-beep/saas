import { Module } from '@nestjs/common';
import { CampaignOutboxModule } from '../rabbitmq/campaign-outbox.module.js';
import { SegmentsModule } from '../segments/segments.module.js';
import { CampaignsController } from './campaigns.controller.js';
import { CampaignsService } from './campaigns.service.js';

@Module({
  imports: [SegmentsModule, CampaignOutboxModule],
  controllers: [CampaignsController],
  providers: [CampaignsService],
  exports: [CampaignsService],
})
export class CampaignsModule {}

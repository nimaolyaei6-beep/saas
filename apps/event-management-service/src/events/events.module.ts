import { Module } from '@nestjs/common';
import { EventsController } from './events.controller.js';
import { EventsService } from './events.service.js';
import { PosterStorageService } from './poster-storage.service.js';
import { PublicEventsController } from './public-events.controller.js';

@Module({
  controllers: [EventsController, PublicEventsController],
  providers: [EventsService, PosterStorageService],
  exports: [EventsService, PosterStorageService],
})
export class EventsModule {}

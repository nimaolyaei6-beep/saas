import { Global, Module } from '@nestjs/common';
import { EventManagementClientService } from './event-management-client.service.js';

@Global()
@Module({
  providers: [EventManagementClientService],
  exports: [EventManagementClientService],
})
export class EventManagementClientModule {}

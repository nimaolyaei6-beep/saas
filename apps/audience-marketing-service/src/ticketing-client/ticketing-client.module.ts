import { Global, Module } from '@nestjs/common';
import { TicketingClientService } from './ticketing-client.service.js';

@Global()
@Module({
  providers: [TicketingClientService],
  exports: [TicketingClientService],
})
export class TicketingClientModule {}

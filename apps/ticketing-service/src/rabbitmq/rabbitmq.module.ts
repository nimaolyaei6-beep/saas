import { Global, Module } from '@nestjs/common';
import { OrderPaidPublisherService } from './order-paid-publisher.service.js';

@Global()
@Module({
  providers: [OrderPaidPublisherService],
  exports: [OrderPaidPublisherService],
})
export class RabbitMqModule {}

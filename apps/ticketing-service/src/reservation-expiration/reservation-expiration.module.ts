import { Module } from '@nestjs/common';
import { ReservationExpirationService } from './reservation-expiration.service.js';

@Module({
  providers: [ReservationExpirationService],
  exports: [ReservationExpirationService],
})
export class ReservationExpirationModule {}

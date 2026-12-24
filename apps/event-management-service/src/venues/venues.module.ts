import { Module } from '@nestjs/common';
import {
  AdminVenueCatalogController,
  TenantVenuesController,
  VenueCatalogController,
} from './venues.controller.js';
import { VenuesService } from './venues.service.js';

@Module({
  controllers: [
    VenueCatalogController,
    TenantVenuesController,
    AdminVenueCatalogController,
  ],
  providers: [VenuesService],
  exports: [VenuesService],
})
export class VenuesModule {}

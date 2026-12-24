import { Module } from '@nestjs/common';
import { InternalServiceKeyGuard } from './guards/internal-service-key.guard.js';
import { InternalController } from './internal.controller.js';
import { InternalService } from './internal.service.js';

@Module({
  controllers: [InternalController],
  providers: [InternalService, InternalServiceKeyGuard],
  exports: [InternalService],
})
export class InternalModule {}

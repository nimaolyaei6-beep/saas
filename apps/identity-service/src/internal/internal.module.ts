import { Module } from '@nestjs/common';
import { InternalServiceKeyGuard } from './guards/internal-service-key.guard.js';
import { InternalController } from './internal.controller.js';
import { InternalUsersController } from './internal-users.controller.js';
import { InternalService } from './internal.service.js';

@Module({
  controllers: [InternalController, InternalUsersController],
  providers: [InternalService, InternalServiceKeyGuard],
  exports: [InternalService],
})
export class InternalModule {}

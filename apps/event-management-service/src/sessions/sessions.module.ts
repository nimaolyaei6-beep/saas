import { Module } from '@nestjs/common';
import { InternalSessionsController } from './internal-sessions.controller.js';
import { SessionsController } from './sessions.controller.js';
import { SessionsService } from './sessions.service.js';

@Module({
  controllers: [SessionsController, InternalSessionsController],
  providers: [SessionsService],
  exports: [SessionsService],
})
export class SessionsModule {}

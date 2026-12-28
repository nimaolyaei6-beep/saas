import { Module } from '@nestjs/common';
import { InternalSessionsController } from './internal-sessions.controller.js';
import { PublicSessionSeatsController } from './public-session-seats.controller.js';
import { SessionSeatsService } from './session-seats.service.js';

@Module({
  controllers: [PublicSessionSeatsController, InternalSessionsController],
  providers: [SessionSeatsService],
  exports: [SessionSeatsService],
})
export class SessionSeatsModule {}

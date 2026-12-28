import { Module } from '@nestjs/common';
import { EventsModule } from '../events/events.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { LifecycleReconciliationService } from './lifecycle-reconciliation.service.js';

@Module({
  imports: [EventsModule, SessionsModule],
  providers: [LifecycleReconciliationService],
  exports: [LifecycleReconciliationService],
})
export class ReconciliationModule {}

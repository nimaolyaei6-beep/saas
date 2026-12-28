import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from './auth/auth.module.js';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard.js';
import { CampaignsModule } from './campaigns/campaigns.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { ResponseInterceptor } from './common/interceptors/response.interceptor.js';
import { validateEnv } from './config/env.validation.js';
import { CustomersModule } from './customers/customers.module.js';
import { DatabaseModule } from './database/database.module.js';
import { EventManagementClientModule } from './event-management-client/event-management-client.module.js';
import { HealthModule } from './health/health.module.js';
import { IdentityClientModule } from './identity-client/identity-client.module.js';
import { CampaignOutboxModule } from './rabbitmq/campaign-outbox.module.js';
import { MessagingConsumerModule } from './rabbitmq/messaging-consumer.module.js';
import { SegmentsModule } from './segments/segments.module.js';
import { TicketingClientModule } from './ticketing-client/ticketing-client.module.js';
import { WaitlistModule } from './waitlist/waitlist.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
      envFilePath: ['../../.env', '.env'],
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    IdentityClientModule,
    EventManagementClientModule,
    TicketingClientModule,
    AuthModule,
    HealthModule,
    CampaignOutboxModule,
    CustomersModule,
    SegmentsModule,
    CampaignsModule,
    WaitlistModule,
    MessagingConsumerModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
  ],
})
export class AppModule {}

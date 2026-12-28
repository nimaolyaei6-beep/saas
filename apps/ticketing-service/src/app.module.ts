import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from './auth/auth.module.js';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { ResponseInterceptor } from './common/interceptors/response.interceptor.js';
import { validateEnv } from './config/env.validation.js';
import { DatabaseModule } from './database/database.module.js';
import { EventManagementClientModule } from './event-management-client/event-management-client.module.js';
import { HealthModule } from './health/health.module.js';
import { IdentityClientModule } from './identity-client/identity-client.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { RabbitMqModule } from './rabbitmq/rabbitmq.module.js';
import { ReservationExpirationModule } from './reservation-expiration/reservation-expiration.module.js';
import { SessionSeatsModule } from './session-seats/session-seats.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      cache: true,
      envFilePath: ['.env', '../../.env'],
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    IdentityClientModule,
    EventManagementClientModule,
    AuthModule,
    RabbitMqModule,
    HealthModule,
    SessionSeatsModule,
    OrdersModule,
    PaymentsModule,
    ReservationExpirationModule,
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

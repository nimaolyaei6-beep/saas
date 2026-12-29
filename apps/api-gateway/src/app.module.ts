import { Module } from '@nestjs/common';
import { GATEWAY_CONFIG, validateEnv } from './config/env.validation.js';
import { HealthController } from './health/health.controller.js';
import { GatewayLogger } from './logging/gateway-logger.js';
import { ProxyService } from './proxy/proxy.service.js';

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: GATEWAY_CONFIG,
      useFactory: () => validateEnv(process.env),
    },
    ProxyService,
    GatewayLogger,
  ],
  exports: [GATEWAY_CONFIG],
})
export class AppModule {}

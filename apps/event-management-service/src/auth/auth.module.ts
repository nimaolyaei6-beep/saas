import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import type { AppEnvConfig } from '../config/env.validation.js';
import { InternalServiceKeyGuard } from './guards/internal-service-key.guard.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { SystemRolesGuard } from './guards/system-roles.guard.js';
import { TenantAccessGuard } from './guards/tenant-access.guard.js';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService<AppEnvConfig, true>) => ({
        secret: configService.get('JWT_SECRET', { infer: true }),
      }),
    }),
  ],
  providers: [JwtAuthGuard, SystemRolesGuard, TenantAccessGuard, InternalServiceKeyGuard],
  exports: [JwtModule, JwtAuthGuard, SystemRolesGuard, TenantAccessGuard, InternalServiceKeyGuard],
})
export class AuthModule {}

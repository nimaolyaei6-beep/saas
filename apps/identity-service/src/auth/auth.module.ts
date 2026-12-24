import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import type { AppEnvConfig } from '../config/env.validation.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { SystemRolesGuard } from './guards/system-roles.guard.js';
import { TenantAccessGuard } from './guards/tenant-access.guard.js';
import { PasswordService } from './password.service.js';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService<AppEnvConfig, true>) => ({
        secret: configService.get('JWT_SECRET', { infer: true }),
        signOptions: {
          expiresIn: configService.get('JWT_ACCESS_EXPIRES_MINUTES', { infer: true }) * 60,
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    JwtAuthGuard,
    SystemRolesGuard,
    TenantAccessGuard,
  ],
  exports: [
    AuthService,
    PasswordService,
    JwtModule,
    JwtAuthGuard,
    SystemRolesGuard,
    TenantAccessGuard,
  ],
})
export class AuthModule {}

import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { ERROR_CODES } from '../../common/constants/error-codes.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { timingSafeSecretEqual } from '../../common/utils/secret-compare.util.js';
import type { AppEnvConfig } from '../../config/env.validation.js';

export const INTERNAL_SERVICE_KEY_HEADER = 'x-internal-service-key';

@Injectable()
export class InternalServiceKeyGuard implements CanActivate {
  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const headerValue = request.headers[INTERNAL_SERVICE_KEY_HEADER];
    const providedKey = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });

    if (!timingSafeSecretEqual(providedKey, expectedKey)) {
      throw new AppException(
        ERROR_CODES.INVALID_INTERNAL_SERVICE_KEY,
        'Invalid or missing internal service key',
        HttpStatus.UNAUTHORIZED,
      );
    }

    return true;
  }
}

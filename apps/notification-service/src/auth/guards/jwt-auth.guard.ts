import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { ERROR_CODES } from '../../common/constants/error-codes.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import type { AppEnvConfig } from '../../config/env.validation.js';
import { IdentityClientService } from '../../identity-client/identity-client.service.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import {
  SYSTEM_ROLES,
  type AuthenticatedRequest,
  type IdentityJwtPayload,
} from '../jwt.types.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
    private readonly identityClient: IdentityClientService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractBearerToken(request);
    if (!token) {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Authentication token is required',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const secret = this.configService.get('JWT_SECRET', { infer: true });
    let payload: IdentityJwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<IdentityJwtPayload>(token, {
        secret,
        algorithms: ['HS256'],
      });
    } catch {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Invalid or expired authentication token',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (
      typeof payload?.sub !== 'string' ||
      !isUUID(payload.sub) ||
      typeof payload?.systemRole !== 'string' ||
      !(SYSTEM_ROLES as readonly string[]).includes(payload.systemRole)
    ) {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Authentication token payload is invalid',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const verifiedUser = await this.identityClient.getCurrentUser(token);
    if (verifiedUser.id.toLowerCase() !== payload.sub.toLowerCase()) {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Authentication token identity mismatch',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (verifiedUser.status !== 'ACTIVE') {
      throw new AppException(
        ERROR_CODES.FORBIDDEN,
        'User account is suspended or inactive',
        HttpStatus.FORBIDDEN,
      );
    }

    request.user = {
      id: verifiedUser.id,
      systemRole: verifiedUser.systemRole,
    };

    return true;
  }

  private extractBearerToken(request: AuthenticatedRequest): string | null {
    const authHeader = request.headers?.authorization;
    const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (typeof raw !== 'string') {
      return null;
    }
    const parts = raw.trim().split(/\s+/);
    if (parts.length !== 2 || parts[0] !== 'Bearer' || parts[1].length === 0) {
      return null;
    }
    return parts[1];
  }
}

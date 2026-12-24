import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ERROR_CODES } from '../../common/constants/error-codes.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import type { AppEnvConfig } from '../../config/env.validation.js';
import { PrismaService } from '../../database/prisma.service.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import type { AuthenticatedRequest, JwtPayload } from '../jwt.types.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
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

    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        secret: this.configService.get('JWT_SECRET', { infer: true }),
      });
    } catch {
      throw new AppException(
        ERROR_CODES.TOKEN_INVALID,
        'Authentication token is invalid or expired',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (!payload?.sub || typeof payload.sub !== 'string') {
      throw new AppException(
        ERROR_CODES.TOKEN_INVALID,
        'Authentication token payload is invalid',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // CRITICAL: Always verify current status and system_role from PostgreSQL.
    // Never rely solely on potentially outdated JWT claims.
    const currentUser = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        fullName: true,
        phone: true,
        email: true,
        systemRole: true,
        status: true,
        createdAt: true,
      },
    });

    if (!currentUser) {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Authenticated user no longer exists',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (currentUser.status !== 'ACTIVE') {
      throw new AppException(
        ERROR_CODES.USER_SUSPENDED,
        'User account is suspended',
        HttpStatus.FORBIDDEN,
      );
    }

    request.user = currentUser;
    return true;
  }

  private extractBearerToken(request: AuthenticatedRequest): string | null {
    const authHeader = request.headers.authorization;
    if (typeof authHeader !== 'string') {
      return null;
    }
    const [scheme, token] = authHeader.trim().split(/\s+/);
    if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) {
      return null;
    }
    return token;
  }
}

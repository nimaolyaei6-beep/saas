import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES } from '../../common/constants/error-codes.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { IdentityClientService } from '../../identity-client/identity-client.service.js';
import { SYSTEM_ROLES_KEY } from '../decorators/system-roles.decorator.js';
import type { AuthenticatedRequest, SystemRole } from '../jwt.types.js';

function extractBearerToken(request: AuthenticatedRequest): string | null {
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

@Injectable()
export class SystemRolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly identityClient: IdentityClientService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<SystemRole[]>(
      SYSTEM_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user) {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Authentication required',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const token = extractBearerToken(request);
    if (!token) {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Authentication token is required',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Verify live account status and current systemRole against Identity Service
    // (GET /api/v1/auth/me) instead of trusting potentially stale JWT claims.
    const currentUser = await this.identityClient.getCurrentUser(token);

    if (currentUser.id !== user.id) {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Authenticated user identity does not match token subject',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (currentUser.status !== 'ACTIVE') {
      throw new AppException(
        ERROR_CODES.FORBIDDEN,
        'User account is suspended or inactive',
        HttpStatus.FORBIDDEN,
      );
    }

    request.user = {
      id: currentUser.id,
      systemRole: currentUser.systemRole,
    };

    if (!requiredRoles.includes(currentUser.systemRole)) {
      throw new AppException(
        ERROR_CODES.INSUFFICIENT_SYSTEM_ROLE,
        'Platform administrator privileges are required for this operation',
        HttpStatus.FORBIDDEN,
      );
    }

    return true;
  }
}

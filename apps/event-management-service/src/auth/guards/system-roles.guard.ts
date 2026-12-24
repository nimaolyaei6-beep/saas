import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES } from '../../common/constants/error-codes.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { SYSTEM_ROLES_KEY } from '../decorators/system-roles.decorator.js';
import type { AuthenticatedRequest, SystemRole } from '../jwt.types.js';

@Injectable()
export class SystemRolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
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

    if (!requiredRoles.includes(user.systemRole)) {
      throw new AppException(
        ERROR_CODES.INSUFFICIENT_SYSTEM_ROLE,
        'Platform administrator privileges are required for this operation',
        HttpStatus.FORBIDDEN,
      );
    }

    return true;
  }
}

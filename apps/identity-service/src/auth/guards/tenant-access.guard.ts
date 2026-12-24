import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isUUID } from 'class-validator';
import type { TenantMemberRole } from '../../../generated/prisma/client.js';
import { ERROR_CODES } from '../../common/constants/error-codes.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { TENANT_ROLES_KEY } from '../decorators/tenant-roles.decorator.js';
import type { AuthenticatedRequest } from '../jwt.types.js';

@Injectable()
export class TenantAccessGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user) {
      throw new AppException(
        ERROR_CODES.UNAUTHORIZED,
        'Authentication required',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const tenantId = request.params?.tenantId;
    if (!tenantId || !isUUID(tenantId)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'A valid tenantId UUID path parameter is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        createdAt: true,
      },
    });

    if (!tenant) {
      throw new AppException(
        ERROR_CODES.TENANT_NOT_FOUND,
        'Tenant not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (tenant.status !== 'ACTIVE') {
      throw new AppException(
        ERROR_CODES.TENANT_SUSPENDED,
        'Tenant is suspended and cannot be accessed for ordinary operations',
        HttpStatus.FORBIDDEN,
      );
    }

    const membership = await this.prisma.tenantMember.findUnique({
      where: {
        tenantId_userId: {
          tenantId: tenant.id,
          userId: user.id,
        },
      },
      select: {
        tenantId: true,
        userId: true,
        role: true,
        joinedAt: true,
      },
    });

    if (!membership) {
      throw new AppException(
        ERROR_CODES.TENANT_ACCESS_DENIED,
        'You are not a member of this tenant',
        HttpStatus.FORBIDDEN,
      );
    }

    const requiredRoles = this.reflector.getAllAndOverride<TenantMemberRole[]>(
      TENANT_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredRoles && requiredRoles.length > 0 && !requiredRoles.includes(membership.role)) {
      throw new AppException(
        ERROR_CODES.INSUFFICIENT_TENANT_ROLE,
        'Your tenant role does not permit this operation',
        HttpStatus.FORBIDDEN,
      );
    }

    request.tenantContext = { tenant, membership };
    return true;
  }
}

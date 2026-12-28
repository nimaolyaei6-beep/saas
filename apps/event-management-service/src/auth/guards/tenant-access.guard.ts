import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { ERROR_CODES } from '../../common/constants/error-codes.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { IdentityClientService } from '../../identity-client/identity-client.service.js';
import { TENANT_MEMBER_ROLES, type AuthenticatedRequest } from '../jwt.types.js';

@Injectable()
export class TenantAccessGuard implements CanActivate {
  constructor(private readonly identityClient: IdentityClientService) {}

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
    if (!tenantId || !isUUID(tenantId, '4')) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'A valid tenantId UUID v4 path parameter is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const tenantContext = await this.identityClient.getTenantContext(
      tenantId,
      user.id,
    );

    if (tenantContext.tenantStatus !== 'ACTIVE') {
      throw new AppException(
        ERROR_CODES.TENANT_SUSPENDED,
        'Tenant is suspended and cannot perform this operation',
        HttpStatus.FORBIDDEN,
      );
    }

    if (!tenantContext.isMember) {
      throw new AppException(
        ERROR_CODES.TENANT_ACCESS_DENIED,
        'You are not an authorized active member of this tenant',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      !tenantContext.memberRole ||
      !(TENANT_MEMBER_ROLES as readonly string[]).includes(tenantContext.memberRole)
    ) {
      throw new AppException(
        ERROR_CODES.INSUFFICIENT_TENANT_ROLE,
        'Only tenant OWNER or MANAGER roles may perform this operation',
        HttpStatus.FORBIDDEN,
      );
    }

    // Tenant membership/role authorization is intentionally separated from commercial
    // subscription entitlement checks so authorized OWNER/MANAGER members retain
    // access to view and cancel existing events/sessions after a subscription expires.
    // Operations requiring an ACTIVE subscription (such as Event publication and
    // maxActiveEvents quota enforcement) enforce it inside the domain service.
    request.tenantContext = tenantContext;
    return true;
  }
}

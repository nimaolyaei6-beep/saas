import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthenticatedRequest, VerifiedTenantContext } from '../jwt.types.js';

export const TenantContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): VerifiedTenantContext => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    return request.tenantContext!;
  },
);

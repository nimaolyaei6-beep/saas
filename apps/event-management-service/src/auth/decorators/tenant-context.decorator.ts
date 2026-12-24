import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AuthenticatedRequest, VerifiedTenantContext } from '../jwt.types.js';

export const CurrentTenantContext = createParamDecorator(
  (_data: unknown, context: ExecutionContext): VerifiedTenantContext | undefined => {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    return req.tenantContext;
  },
);

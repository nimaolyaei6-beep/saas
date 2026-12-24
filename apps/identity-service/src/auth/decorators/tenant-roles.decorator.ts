import { SetMetadata } from '@nestjs/common';
import type { TenantMemberRole } from '../../../generated/prisma/client.js';

export const TENANT_ROLES_KEY = 'tenantRoles';
export const RequireTenantRoles = (...roles: TenantMemberRole[]) =>
  SetMetadata(TENANT_ROLES_KEY, roles);

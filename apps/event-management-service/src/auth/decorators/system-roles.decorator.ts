import { SetMetadata } from '@nestjs/common';
import type { SystemRole } from '../jwt.types.js';

export const SYSTEM_ROLES_KEY = 'systemRoles';
export const RequireSystemRoles = (...roles: SystemRole[]) =>
  SetMetadata(SYSTEM_ROLES_KEY, roles);

import type { SystemRole, TenantMemberRole, TenantStatus, UserStatus } from '../../generated/prisma/client.js';

export interface JwtPayload {
  sub: string;
  systemRole: SystemRole;
  iat?: number;
  exp?: number;
}

export interface AuthenticatedUser {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  systemRole: SystemRole;
  status: UserStatus;
  createdAt: Date;
}

export interface VerifiedTenantContext {
  tenant: {
    id: string;
    name: string;
    slug: string;
    status: TenantStatus;
    createdAt: Date;
  };
  membership: {
    tenantId: string;
    userId: string;
    role: TenantMemberRole;
    joinedAt: Date;
  };
}

export interface AuthenticatedRequest {
  user?: AuthenticatedUser;
  tenantContext?: VerifiedTenantContext;
  params: Record<string, string | undefined>;
  headers: Record<string, string | string[] | undefined>;
}

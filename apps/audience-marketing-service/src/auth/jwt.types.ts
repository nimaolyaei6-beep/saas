export const SYSTEM_ROLES = ['PLATFORM_ADMIN', 'USER'] as const;
export type SystemRole = (typeof SYSTEM_ROLES)[number];

export const USER_STATUSES = ['ACTIVE', 'SUSPENDED'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const TENANT_STATUSES = ['ACTIVE', 'SUSPENDED'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

export const TENANT_MEMBER_ROLES = ['OWNER', 'MANAGER'] as const;
export type TenantMemberRole = (typeof TENANT_MEMBER_ROLES)[number];

export const SUBSCRIPTION_STATUSES = ['ACTIVE', 'EXPIRED', 'CANCELLED'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface IdentityJwtPayload {
  sub: string;
  systemRole: SystemRole;
  iat?: number;
  exp?: number;
}

export interface AuthenticatedUser {
  id: string;
  systemRole: SystemRole;
}

export interface VerifiedIdentityUser {
  id: string;
  systemRole: SystemRole;
  status: UserStatus;
}

export interface VerifiedTenantContext {
  tenantId: string;
  tenantStatus: TenantStatus;
  isMember: boolean;
  memberRole: TenantMemberRole | null;
  subscriptionStatus: SubscriptionStatus | null;
  startsAt: string | null;
  endsAt: string | null;
  planId: string | null;
  planName: string | null;
  maxActiveEvents: number | null;
  maxCampaignsPerMonth: number | null;
}

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  params?: Record<string, string | undefined>;
  user?: AuthenticatedUser;
  tenantContext?: VerifiedTenantContext;
}

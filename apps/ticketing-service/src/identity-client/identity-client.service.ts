import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import {
  SUBSCRIPTION_STATUSES,
  SYSTEM_ROLES,
  TENANT_MEMBER_ROLES,
  TENANT_STATUSES,
  USER_STATUSES,
  type SubscriptionStatus,
  type SystemRole,
  type TenantMemberRole,
  type TenantStatus,
  type UserStatus,
  type VerifiedIdentityUser,
  type VerifiedTenantContext,
} from '../auth/jwt.types.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { fetchJsonWithTimeout } from '../common/utils/http-client.util.js';
import type { AppEnvConfig } from '../config/env.validation.js';

export const INTERNAL_SERVICE_KEY_HEADER = 'x-internal-service-key';

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function validateTenantContextPayload(
  rawData: unknown,
  expectedTenantId: string,
): VerifiedTenantContext | null {
  if (typeof rawData !== 'object' || rawData === null) {
    return null;
  }
  const d = rawData as Record<string, unknown>;

  if (typeof d.tenantId !== 'string' || !isUUID(d.tenantId) || d.tenantId !== expectedTenantId) {
    return null;
  }
  if (
    typeof d.tenantStatus !== 'string' ||
    !(TENANT_STATUSES as readonly string[]).includes(d.tenantStatus)
  ) {
    return null;
  }
  if (typeof d.isMember !== 'boolean') {
    return null;
  }
  if (
    d.memberRole !== null &&
    (typeof d.memberRole !== 'string' ||
      !(TENANT_MEMBER_ROLES as readonly string[]).includes(d.memberRole))
  ) {
    return null;
  }
  if (
    d.subscriptionStatus !== null &&
    (typeof d.subscriptionStatus !== 'string' ||
      !(SUBSCRIPTION_STATUSES as readonly string[]).includes(d.subscriptionStatus))
  ) {
    return null;
  }
  if (
    !isNullableString(d.startsAt) ||
    !isNullableString(d.endsAt) ||
    !isNullableString(d.planId) ||
    !isNullableString(d.planName) ||
    !isNullableNumber(d.maxActiveEvents) ||
    !isNullableNumber(d.maxCampaignsPerMonth)
  ) {
    return null;
  }

  return {
    tenantId: d.tenantId,
    tenantStatus: d.tenantStatus as TenantStatus,
    isMember: d.isMember,
    memberRole: d.memberRole as TenantMemberRole | null,
    subscriptionStatus: d.subscriptionStatus as SubscriptionStatus | null,
    startsAt: d.startsAt,
    endsAt: d.endsAt,
    planId: d.planId,
    planName: d.planName,
    maxActiveEvents: d.maxActiveEvents,
    maxCampaignsPerMonth: d.maxCampaignsPerMonth,
  };
}

function validateCurrentUserPayload(rawData: unknown): VerifiedIdentityUser | null {
  if (typeof rawData !== 'object' || rawData === null) {
    return null;
  }
  const d = rawData as Record<string, unknown>;

  if (typeof d.id !== 'string' || !isUUID(d.id)) {
    return null;
  }
  if (
    typeof d.systemRole !== 'string' ||
    !(SYSTEM_ROLES as readonly string[]).includes(d.systemRole)
  ) {
    return null;
  }
  if (
    typeof d.status !== 'string' ||
    !(USER_STATUSES as readonly string[]).includes(d.status)
  ) {
    return null;
  }

  return {
    id: d.id,
    systemRole: d.systemRole as SystemRole,
    status: d.status as UserStatus,
  };
}

@Injectable()
export class IdentityClientService {
  private readonly logger = new Logger(IdentityClientService.name);

  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  async getTenantContext(
    tenantId: string,
    userId: string,
  ): Promise<VerifiedTenantContext> {
    const baseUrl = this.configService.get('IDENTITY_SERVICE_URL', { infer: true });
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    const payload = await fetchJsonWithTimeout({
      url: `${baseUrl}/api/v1/internal/tenants/${encodeURIComponent(tenantId)}/context`,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_SERVICE_KEY_HEADER]: internalServiceKey,
        },
        body: JSON.stringify({ userId }),
      },
      timeoutMs,
      logger: this.logger,
      operationLabel: 'Identity tenant-context',
      unavailableCode: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      unavailableMessage:
        'Unable to verify tenant context with Identity Service at this time',
      statusExceptions: {
        [HttpStatus.NOT_FOUND]: {
          code: ERROR_CODES.TENANT_NOT_FOUND,
          message: 'Tenant not found',
          status: HttpStatus.NOT_FOUND,
        },
      },
    });

    if (
      typeof payload !== 'object' ||
      payload === null ||
      (payload as Record<string, unknown>).success !== true
    ) {
      this.logger.error('Identity tenant-context response envelope was malformed.');
      throw new AppException(
        ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
        'Received malformed response envelope from Identity Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const validated = validateTenantContextPayload(
      (payload as Record<string, unknown>).data,
      tenantId,
    );
    if (!validated) {
      this.logger.error('Identity tenant-context payload failed schema validation.');
      throw new AppException(
        ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
        'Received invalid tenant context payload from Identity Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return validated;
  }

  async getCurrentUser(accessToken: string): Promise<VerifiedIdentityUser> {
    const baseUrl = this.configService.get('IDENTITY_SERVICE_URL', { infer: true });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    const payload = await fetchJsonWithTimeout({
      url: `${baseUrl}/api/v1/auth/me`,
      init: {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      timeoutMs,
      logger: this.logger,
      operationLabel: 'Identity current-user',
      unavailableCode: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
      unavailableMessage:
        'Unable to verify user status with Identity Service at this time',
      statusExceptions: {
        [HttpStatus.UNAUTHORIZED]: {
          code: ERROR_CODES.UNAUTHORIZED,
          message: 'Authentication token is invalid, expired, or user no longer exists',
          status: HttpStatus.UNAUTHORIZED,
        },
        [HttpStatus.FORBIDDEN]: {
          code: ERROR_CODES.FORBIDDEN,
          message: 'User account is suspended or inactive',
          status: HttpStatus.FORBIDDEN,
        },
      },
    });

    if (
      typeof payload !== 'object' ||
      payload === null ||
      (payload as Record<string, unknown>).success !== true
    ) {
      this.logger.error('Identity current-user response envelope was malformed.');
      throw new AppException(
        ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
        'Received malformed response envelope from Identity Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const validated = validateCurrentUserPayload(
      (payload as Record<string, unknown>).data,
    );
    if (!validated) {
      this.logger.error('Identity current-user payload failed schema validation.');
      throw new AppException(
        ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
        'Received invalid user profile payload from Identity Service',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return validated;
  }

  /**
   * Batch resolves user display names ({ id, fullName }) from Identity Service.
   * Processes unique UUIDs in chunks of 100 and degrades gracefully on errors/timeouts.
   */
  async batchLookupUsers(userIds: readonly string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uniqueIds = [...new Set(userIds.filter((id) => isUUID(id, '4')))];
    if (uniqueIds.length === 0) {
      return result;
    }

    const baseUrl = this.configService.get('IDENTITY_SERVICE_URL', { infer: true });
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    for (let i = 0; i < uniqueIds.length; i += 100) {
      const chunk = uniqueIds.slice(i, i + 100);
      try {
        const payload = await fetchJsonWithTimeout({
          url: `${baseUrl}/api/v1/internal/users/batch-lookup`,
          init: {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              [INTERNAL_SERVICE_KEY_HEADER]: internalServiceKey,
            },
            body: JSON.stringify({ userIds: chunk }),
          },
          timeoutMs,
          logger: this.logger,
          operationLabel: 'Identity users batch-lookup',
          unavailableCode: ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
          unavailableMessage: 'Unable to resolve user display names',
        });

        const data = (payload as Record<string, unknown> | null)?.data as
          | Record<string, unknown>
          | undefined;
        const users = Array.isArray(data?.users) ? data.users : [];
        for (const entry of users) {
          if (typeof entry !== 'object' || entry === null) {
            continue;
          }
          const rec = entry as Record<string, unknown>;
          if (typeof rec.id === 'string' && typeof rec.fullName === 'string') {
            result.set(rec.id, rec.fullName);
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Identity users batch-lookup degraded gracefully for chunk starting at ${i}: ${message}`,
        );
      }
    }

    return result;
  }
}

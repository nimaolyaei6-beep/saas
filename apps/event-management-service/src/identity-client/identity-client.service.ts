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
import { ERROR_CODES, type ErrorCode } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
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

function createAbortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function isAbortFailure(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError');
}

async function readJsonWithAbort(response: Response, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) {
    throw createAbortError();
  }

  const jsonPromise = response.json();
  // Prevent unhandled rejection if abort wins the race and jsonPromise rejects later.
  jsonPromise.catch(() => undefined);

  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      jsonPromise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(createAbortError());
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

interface HttpStatusErrorMapping {
  code: ErrorCode;
  message: string;
  status: HttpStatus;
}

@Injectable()
export class IdentityClientService {
  private readonly logger = new Logger(IdentityClientService.name);

  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  /**
   * Calls Identity Service internal tenant-context endpoint with backend-only
   * internal service key and bounded timeout covering headers and body parsing.
   * Fails closed with 503 on any transport, timeout, status (except 404), or
   * response-validation failure.
   */
  async getTenantContext(
    tenantId: string,
    userId: string,
  ): Promise<VerifiedTenantContext> {
    const baseUrl = this.configService.get('IDENTITY_SERVICE_URL', { infer: true });
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY', {
      infer: true,
    });

    const payload = await this.fetchJsonWithTimeout({
      url: `${baseUrl}/api/v1/internal/tenants/${encodeURIComponent(tenantId)}/context`,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_SERVICE_KEY_HEADER]: internalServiceKey,
        },
        body: JSON.stringify({ userId }),
      },
      operationLabel: 'tenant-context',
      unavailableMessage: 'Unable to verify tenant context with Identity Service at this time',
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

  /**
   * Calls Identity Service GET /api/v1/auth/me with the caller's Bearer token
   * to verify the user's current database status and systemRole live (no caching).
   * Timeout covers both request headers and response body parsing.
   * Never logs tokens or secrets. Fails closed on transport, timeout, status, or
   * response-validation failures.
   */
  async getCurrentUser(accessToken: string): Promise<VerifiedIdentityUser> {
    const baseUrl = this.configService.get('IDENTITY_SERVICE_URL', { infer: true });

    const payload = await this.fetchJsonWithTimeout({
      url: `${baseUrl}/api/v1/auth/me`,
      init: {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      operationLabel: 'current-user',
      unavailableMessage:
        'Unable to verify administrator status with Identity Service at this time',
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

  private async fetchJsonWithTimeout(options: {
    url: string;
    init: Omit<RequestInit, 'signal'>;
    operationLabel: string;
    unavailableMessage: string;
    statusExceptions?: Partial<Record<number, HttpStatusErrorMapping>>;
  }): Promise<unknown> {
    const timeoutMs = this.configService.get('SERVICE_HTTP_TIMEOUT_MS', {
      infer: true,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let response: Response;
      try {
        response = await fetch(options.url, {
          ...options.init,
          signal: controller.signal,
        });
      } catch (error) {
        const reason = isAbortFailure(error, controller.signal) ? 'timeout' : 'network error';
        this.logger.error(`Identity ${options.operationLabel} request failed (${reason}).`);
        throw new AppException(
          ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
          options.unavailableMessage,
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      const mapped = options.statusExceptions?.[response.status];
      if (mapped) {
        throw new AppException(mapped.code, mapped.message, mapped.status);
      }

      if (!response.ok) {
        this.logger.error(
          `Identity ${options.operationLabel} endpoint returned unexpected HTTP status ${response.status}.`,
        );
        throw new AppException(
          ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
          options.unavailableMessage,
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      try {
        return await readJsonWithAbort(response, controller.signal);
      } catch (error) {
        if (isAbortFailure(error, controller.signal)) {
          this.logger.error(`Identity ${options.operationLabel} request failed (timeout).`);
          throw new AppException(
            ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
            options.unavailableMessage,
            HttpStatus.SERVICE_UNAVAILABLE,
          );
        }
        this.logger.error(`Identity ${options.operationLabel} response was not valid JSON.`);
        throw new AppException(
          ERROR_CODES.IDENTITY_SERVICE_UNAVAILABLE,
          'Received invalid response from Identity Service',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

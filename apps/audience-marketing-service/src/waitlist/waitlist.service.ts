import { HttpStatus, Injectable } from '@nestjs/common';
import { WaitlistStatus } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import {
  buildPaginationMeta,
  type PaginationMetaDto,
  type PaginationQueryDto,
} from '../common/dto/pagination-query.dto.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { EventManagementClientService } from '../event-management-client/event-management-client.service.js';
import { TicketingClientService } from '../ticketing-client/ticketing-client.service.js';

export interface WaitlistEntryResponse {
  sessionId: string;
  userId: string;
  tenantId: string;
  status: WaitlistStatus;
  createdAt: Date;
  updatedAt: Date;
}

function mapWaitlistEntry(entry: {
  sessionId: string;
  userId: string;
  tenantId: string;
  status: WaitlistStatus;
  createdAt: Date;
  updatedAt: Date;
}): WaitlistEntryResponse {
  return {
    sessionId: entry.sessionId,
    userId: entry.userId,
    tenantId: entry.tenantId,
    status: entry.status,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

@Injectable()
export class WaitlistService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventManagementClient: EventManagementClientService,
    private readonly ticketingClient: TicketingClientService,
  ) {}

  /**
   * Registers or reactivates the authenticated customer's waitlist interest for a
   * genuinely sold-out session. Never trusts client-provided userId or tenantId.
   * Never allocates tickets or seats.
   */
  async joinWaitlist(
    sessionId: string,
    authenticatedUserId: string,
  ): Promise<WaitlistEntryResponse> {
    const sessionContext = await this.eventManagementClient.getSessionContext(sessionId);

    if (
      sessionContext.eventStatus !== 'PUBLISHED' ||
      sessionContext.sessionStatus !== 'SCHEDULED' ||
      sessionContext.salesEligible !== true
    ) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_ELIGIBLE_FOR_WAITLIST,
        'Waitlist registration is only allowed for published, scheduled, active sessions',
        HttpStatus.CONFLICT,
      );
    }

    const inventory = await this.ticketingClient.getSessionInventorySummary(sessionId);

    if (inventory.tenantId !== sessionContext.tenantId) {
      throw new AppException(
        ERROR_CODES.TICKETING_SERVICE_UNAVAILABLE,
        'Session tenant mismatch detected between Event Management and Ticketing services',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    if (!inventory.isSoldOut) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_SOLD_OUT,
        'Waitlist registration is only allowed when every seat is SOLD and no AVAILABLE or RESERVED seats remain',
        HttpStatus.CONFLICT,
        {
          totalSeats: inventory.totalSeats,
          availableSeats: inventory.availableSeats,
          reservedSeats: inventory.reservedSeats,
          soldSeats: inventory.soldSeats,
          salesOpen: inventory.salesOpen,
        },
      );
    }

    const now = new Date();
    const entry = await this.prisma.waitlistEntry.upsert({
      where: {
        sessionId_userId: {
          sessionId: sessionContext.sessionId,
          userId: authenticatedUserId,
        },
      },
      create: {
        sessionId: sessionContext.sessionId,
        userId: authenticatedUserId,
        tenantId: sessionContext.tenantId,
        status: WaitlistStatus.ACTIVE,
        createdAt: now,
        updatedAt: now,
      },
      update: {
        status: WaitlistStatus.ACTIVE,
        tenantId: sessionContext.tenantId,
        updatedAt: now,
      },
    });

    return mapWaitlistEntry(entry);
  }

  /**
   * Cancels the authenticated customer's waitlist entry by transitioning its
   * status to CANCELLED while preserving the original created_at timestamp.
   */
  async leaveWaitlist(
    sessionId: string,
    authenticatedUserId: string,
  ): Promise<WaitlistEntryResponse> {
    const existing = await this.prisma.waitlistEntry.findUnique({
      where: {
        sessionId_userId: {
          sessionId,
          userId: authenticatedUserId,
        },
      },
    });

    if (!existing) {
      throw new AppException(
        ERROR_CODES.WAITLIST_ENTRY_NOT_FOUND,
        'Waitlist entry was not found for this session',
        HttpStatus.NOT_FOUND,
      );
    }

    if (existing.status === WaitlistStatus.CANCELLED) {
      return mapWaitlistEntry(existing);
    }

    const updated = await this.prisma.waitlistEntry.update({
      where: {
        sessionId_userId: {
          sessionId,
          userId: authenticatedUserId,
        },
      },
      data: {
        status: WaitlistStatus.CANCELLED,
      },
    });

    return mapWaitlistEntry(updated);
  }

  /**
   * Returns the active waitlist count and paginated list of interested customers
   * for a session owned by the authorized tenant.
   */
  async listTenantSessionWaitlist(
    tenantId: string,
    sessionId: string,
    query: PaginationQueryDto,
  ): Promise<{
    sessionId: string;
    activeCount: number;
    items: Array<{ userId: string; status: WaitlistStatus; createdAt: Date; updatedAt: Date }>;
    meta: PaginationMetaDto;
  }> {
    const sessionContext = await this.eventManagementClient.getSessionContext(sessionId);
    if (sessionContext.tenantId !== tenantId) {
      throw new AppException(
        ERROR_CODES.SESSION_NOT_FOUND,
        'Session was not found in this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    const skip = (query.page - 1) * query.limit;
    const whereClause = {
      tenantId,
      sessionId,
      status: WaitlistStatus.ACTIVE,
    };

    const [entries, total] = await this.prisma.$transaction([
      this.prisma.waitlistEntry.findMany({
        where: whereClause,
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
        skip,
        take: query.limit,
        select: {
          userId: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.waitlistEntry.count({ where: whereClause }),
    ]);

    return {
      sessionId,
      activeCount: total,
      items: entries,
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }
}

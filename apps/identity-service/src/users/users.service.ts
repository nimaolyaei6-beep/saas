import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma, UserStatus } from '../../generated/prisma/client.js';
import type { PaginatedAdminUsersResponseDto } from './dto/admin-user-list-response.dto.js';
import type { ListUsersQueryDto } from './dto/list-users-query.dto.js';
import type { UserResponseDto } from './dto/user-response.dto.js';

export const PUBLIC_USER_SELECT = {
  id: true,
  fullName: true,
  phone: true,
  email: true,
  systemRole: true,
  status: true,
  createdAt: true,
} as const;

export const ADMIN_USER_LIST_SELECT = {
  id: true,
  fullName: true,
  status: true,
  createdAt: true,
} as const;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findSafeById(userId: string): Promise<UserResponseDto | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: PUBLIC_USER_SELECT,
    });
  }

  async listUsersAdmin(query: ListUsersQueryDto): Promise<PaginatedAdminUsersResponseDto> {
    const where: Prisma.UserWhereInput = {};
    if (query.status) {
      where.status = query.status;
    }
    const term = query.search?.trim();
    if (term) {
      if (UUID_REGEX.test(term)) {
        where.OR = [
          { id: term },
          { fullName: { contains: term, mode: 'insensitive' } },
        ];
      } else {
        where.fullName = { contains: term, mode: 'insensitive' };
      }
    }

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: ADMIN_USER_LIST_SELECT,
        skip,
        take: query.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit) || 1,
      },
    };
  }

  async updateUserStatus(
    userId: string,
    status: UserStatus,
    actingAdminId: string,
  ): Promise<UserResponseDto> {
    if (userId === actingAdminId && status === 'SUSPENDED') {
      throw new AppException(
        ERROR_CODES.CANNOT_SUSPEND_SELF,
        'A platform administrator cannot suspend their own account',
        HttpStatus.BAD_REQUEST,
      );
    }

    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppException(
        ERROR_CODES.USER_NOT_FOUND,
        'User not found',
        HttpStatus.NOT_FOUND,
      );
    }

    return this.prisma.user.update({
      where: { id: userId },
      data: { status },
      select: PUBLIC_USER_SELECT,
    });
  }
}

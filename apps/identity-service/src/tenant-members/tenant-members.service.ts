import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { isUniqueConstraintError } from '../common/utils/prisma-error.util.js';
import { PrismaService } from '../database/prisma.service.js';
import { TenantMemberRole, UserStatus } from '../../generated/prisma/client.js';
import type { TenantMemberResponseDto } from './dto/member-response.dto.js';

const MEMBER_INCLUDE = {
  user: {
    select: {
      id: true,
      fullName: true,
      phone: true,
      email: true,
      status: true,
    },
  },
} as const;

@Injectable()
export class TenantMembersService {
  constructor(private readonly prisma: PrismaService) {}

  async listMembers(tenantId: string): Promise<TenantMemberResponseDto[]> {
    return this.prisma.tenantMember.findMany({
      where: { tenantId },
      include: MEMBER_INCLUDE,
      orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
    });
  }

  async addManager(tenantId: string, userId: string): Promise<TenantMemberResponseDto> {
    const targetUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true },
    });

    if (!targetUser) {
      throw new AppException(
        ERROR_CODES.TARGET_USER_NOT_FOUND,
        'Target user does not exist',
        HttpStatus.NOT_FOUND,
      );
    }

    if (targetUser.status !== UserStatus.ACTIVE) {
      throw new AppException(
        ERROR_CODES.TARGET_USER_SUSPENDED,
        'Cannot add a suspended user as manager',
        HttpStatus.BAD_REQUEST,
      );
    }

    const existingMembership = await this.prisma.tenantMember.findUnique({
      where: {
        tenantId_userId: {
          tenantId,
          userId,
        },
      },
      select: { role: true },
    });

    if (existingMembership) {
      throw new AppException(
        ERROR_CODES.MEMBER_ALREADY_EXISTS,
        'This user is already a member of this tenant',
        HttpStatus.CONFLICT,
      );
    }

    const existingManager = await this.prisma.tenantMember.findFirst({
      where: {
        tenantId,
        role: TenantMemberRole.MANAGER,
      },
      select: { userId: true },
    });

    if (existingManager) {
      throw new AppException(
        ERROR_CODES.MANAGER_ALREADY_EXISTS,
        'This tenant already has a manager. Remove the existing manager first.',
        HttpStatus.CONFLICT,
      );
    }

    try {
      return await this.prisma.tenantMember.create({
        data: {
          tenantId,
          userId,
          role: TenantMemberRole.MANAGER,
        },
        include: MEMBER_INCLUDE,
      });
    } catch (error) {
      if (isUniqueConstraintError(error, 'tenant_members_one_manager_per_tenant')) {
        throw new AppException(
          ERROR_CODES.MANAGER_ALREADY_EXISTS,
          'This tenant already has a manager',
          HttpStatus.CONFLICT,
        );
      }
      if (isUniqueConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.MEMBER_ALREADY_EXISTS,
          'This user is already a member of this tenant',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async removeManager(tenantId: string, userId: string): Promise<{ removed: true; userId: string }> {
    const membership = await this.prisma.tenantMember.findUnique({
      where: {
        tenantId_userId: {
          tenantId,
          userId,
        },
      },
      select: { role: true },
    });

    if (!membership) {
      throw new AppException(
        ERROR_CODES.MANAGER_NOT_FOUND,
        'Specified user is not a member of this tenant',
        HttpStatus.NOT_FOUND,
      );
    }

    if (membership.role === TenantMemberRole.OWNER) {
      throw new AppException(
        ERROR_CODES.CANNOT_REMOVE_OWNER,
        'The tenant OWNER cannot be removed',
        HttpStatus.FORBIDDEN,
      );
    }

    await this.prisma.tenantMember.delete({
      where: {
        tenantId_userId: {
          tenantId,
          userId,
        },
      },
    });

    return { removed: true, userId };
  }
}

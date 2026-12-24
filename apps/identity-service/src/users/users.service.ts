import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import type { UserStatus } from '../../generated/prisma/client.js';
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

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findSafeById(userId: string): Promise<UserResponseDto | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: PUBLIC_USER_SELECT,
    });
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

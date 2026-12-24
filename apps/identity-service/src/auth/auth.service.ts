import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { normalizeEmail, normalizePhone } from '../common/utils/normalizers.js';
import { isUniqueConstraintError } from '../common/utils/prisma-error.util.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { PrismaService } from '../database/prisma.service.js';
import { SystemRole, UserStatus } from '../../generated/prisma/client.js';
import type { AuthResponseDto } from './dto/auth-response.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RegisterDto } from './dto/register.dto.js';
import type { AuthenticatedUser, JwtPayload } from './jwt.types.js';
import { PasswordService } from './password.service.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResponseDto> {
    const phone = normalizePhone(dto.phone);
    const email = normalizeEmail(dto.email);
    const fullName = dto.fullName.trim();

    if (phone.length < 7 || phone.length > 20) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'Normalized phone number length must be between 7 and 20 characters',
        HttpStatus.BAD_REQUEST,
      );
    }

    const passwordHash = await this.passwordService.hash(dto.password);

    try {
      const user = await this.prisma.user.create({
        data: {
          fullName,
          phone,
          email,
          passwordHash,
          systemRole: SystemRole.USER,
          status: UserStatus.ACTIVE,
        },
        select: {
          id: true,
          fullName: true,
          phone: true,
          email: true,
          systemRole: true,
          status: true,
          createdAt: true,
        },
      });

      return this.buildAuthResponse(user);
    } catch (error) {
      if (isUniqueConstraintError(error, 'phone')) {
        throw new AppException(
          ERROR_CODES.PHONE_ALREADY_EXISTS,
          'A user with this phone number is already registered',
          HttpStatus.CONFLICT,
        );
      }
      if (isUniqueConstraintError(error, 'email')) {
        throw new AppException(
          ERROR_CODES.EMAIL_ALREADY_EXISTS,
          'A user with this email address is already registered',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const phone = normalizePhone(dto.phone);

    const user = await this.prisma.user.findUnique({
      where: { phone },
      select: {
        id: true,
        fullName: true,
        phone: true,
        email: true,
        passwordHash: true,
        systemRole: true,
        status: true,
        createdAt: true,
      },
    });

    if (!user) {
      await this.passwordService.verifyDummy(dto.password);
      throw new AppException(
        ERROR_CODES.INVALID_CREDENTIALS,
        'Invalid phone number or password',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const isPasswordValid = await this.passwordService.verify(
      user.passwordHash,
      dto.password,
    );
    if (!isPasswordValid) {
      throw new AppException(
        ERROR_CODES.INVALID_CREDENTIALS,
        'Invalid phone number or password',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (user.status !== UserStatus.ACTIVE) {
      throw new AppException(
        ERROR_CODES.USER_SUSPENDED,
        'User account is suspended',
        HttpStatus.FORBIDDEN,
      );
    }

    const safeUser: AuthenticatedUser = {
      id: user.id,
      fullName: user.fullName,
      phone: user.phone,
      email: user.email,
      systemRole: user.systemRole,
      status: user.status,
      createdAt: user.createdAt,
    };

    return this.buildAuthResponse(safeUser);
  }

  private async buildAuthResponse(user: AuthenticatedUser): Promise<AuthResponseDto> {
    const expiresMinutes = this.configService.get('JWT_ACCESS_EXPIRES_MINUTES', {
      infer: true,
    });
    const expiresInSeconds = expiresMinutes * 60;
    const payload: JwtPayload = {
      sub: user.id,
      systemRole: user.systemRole,
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.get('JWT_SECRET', { infer: true }),
      expiresIn: expiresInSeconds,
    });

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: expiresInSeconds,
      user,
    };
  }
}

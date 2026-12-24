import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import {
  isCheckConstraintError,
  isExclusionConstraintError,
  isForeignKeyConstraintError,
  isUniqueConstraintError,
} from '../common/utils/prisma-error.util.js';
import {
  doTimeRangesOverlap,
  formatTimeToHHMM,
  parseTimeToSeconds,
  prismaTimeToSeconds,
  timeStringToPrismaDate,
} from '../common/utils/time-format.util.js';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateTimeSlotDto, UpdateTimeSlotDto } from './dto/time-slot.dto.js';

export interface TimeSlotResponse {
  id: string;
  startsAt: string;
  endsAt: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function mapTimeSlot(slot: {
  id: string;
  startsAt: Date;
  endsAt: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): TimeSlotResponse {
  return {
    id: slot.id,
    startsAt: formatTimeToHHMM(slot.startsAt),
    endsAt: formatTimeToHHMM(slot.endsAt),
    isActive: slot.isActive,
    createdAt: slot.createdAt,
    updatedAt: slot.updatedAt,
  };
}

@Injectable()
export class TimeSlotsService {
  constructor(private readonly prisma: PrismaService) {}

  async listActiveTimeSlots(): Promise<TimeSlotResponse[]> {
    const slots = await this.prisma.timeSlot.findMany({
      where: { isActive: true },
      orderBy: [{ startsAt: 'asc' }],
    });
    return slots.map(mapTimeSlot);
  }

  async listAllTimeSlots(): Promise<TimeSlotResponse[]> {
    const slots = await this.prisma.timeSlot.findMany({
      orderBy: [{ startsAt: 'asc' }],
    });
    return slots.map(mapTimeSlot);
  }

  async createTimeSlot(dto: CreateTimeSlotDto): Promise<TimeSlotResponse> {
    const startSec = parseTimeToSeconds(dto.startsAt);
    const endSec = parseTimeToSeconds(dto.endsAt);
    if (startSec >= endSec) {
      throw new AppException(
        ERROR_CODES.TIME_SLOT_INVALID_RANGE,
        'TimeSlot startsAt must be earlier than endsAt',
        HttpStatus.BAD_REQUEST,
      );
    }

    const isActive = dto.isActive ?? true;
    const startsAt = timeStringToPrismaDate(dto.startsAt);
    const endsAt = timeStringToPrismaDate(dto.endsAt);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (isActive) {
          await this.assertNoActiveOverlap(tx, startSec, endSec);
        }

        const created = await tx.timeSlot.create({
          data: { startsAt, endsAt, isActive },
        });
        return mapTimeSlot(created);
      });
    } catch (error) {
      if (isExclusionConstraintError(error, 'time_slots_no_active_overlap_excl')) {
        throw new AppException(
          ERROR_CODES.TIME_SLOT_OVERLAP,
          'Active time slot overlaps with an existing active time slot',
          HttpStatus.CONFLICT,
        );
      }
      if (isUniqueConstraintError(error, 'time_slots_starts_at_ends_at_key')) {
        throw new AppException(
          ERROR_CODES.TIME_SLOT_EXISTS,
          'A time slot with the exact same start and end times already exists',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error, 'time_slots_valid_range_check')) {
        throw new AppException(
          ERROR_CODES.TIME_SLOT_INVALID_RANGE,
          'TimeSlot startsAt must be earlier than endsAt',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }
  }

  async updateTimeSlot(
    timeSlotId: string,
    dto: UpdateTimeSlotDto,
  ): Promise<TimeSlotResponse> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.timeSlot.findUnique({ where: { id: timeSlotId } });
        if (!existing) {
          throw new AppException(
            ERROR_CODES.TIME_SLOT_NOT_FOUND,
            'TimeSlot not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const nextStartSec =
          dto.startsAt !== undefined
            ? parseTimeToSeconds(dto.startsAt)
            : prismaTimeToSeconds(existing.startsAt);
        const nextEndSec =
          dto.endsAt !== undefined
            ? parseTimeToSeconds(dto.endsAt)
            : prismaTimeToSeconds(existing.endsAt);

        if (nextStartSec >= nextEndSec) {
          throw new AppException(
            ERROR_CODES.TIME_SLOT_INVALID_RANGE,
            'TimeSlot startsAt must be earlier than endsAt',
            HttpStatus.BAD_REQUEST,
          );
        }

        const timesChanged =
          nextStartSec !== prismaTimeToSeconds(existing.startsAt) ||
          nextEndSec !== prismaTimeToSeconds(existing.endsAt);

        if (timesChanged) {
          const refCount = await tx.session.count({ where: { timeSlotId } });
          if (refCount > 0) {
            throw new AppException(
              ERROR_CODES.TIME_SLOT_IN_USE,
              'TimeSlot is referenced by sessions; its start and end times cannot be modified (deactivate it instead)',
              HttpStatus.CONFLICT,
            );
          }
        }

        const nextActive = dto.isActive ?? existing.isActive;
        if (nextActive) {
          await this.assertNoActiveOverlap(tx, nextStartSec, nextEndSec, timeSlotId);
        }

        const updated = await tx.timeSlot.update({
          where: { id: timeSlotId },
          data: {
            ...(dto.startsAt !== undefined
              ? { startsAt: timeStringToPrismaDate(dto.startsAt) }
              : {}),
            ...(dto.endsAt !== undefined
              ? { endsAt: timeStringToPrismaDate(dto.endsAt) }
              : {}),
            ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          },
        });

        return mapTimeSlot(updated);
      });
    } catch (error) {
      if (isExclusionConstraintError(error, 'time_slots_no_active_overlap_excl')) {
        throw new AppException(
          ERROR_CODES.TIME_SLOT_OVERLAP,
          'Active time slot overlaps with an existing active time slot',
          HttpStatus.CONFLICT,
        );
      }
      if (isUniqueConstraintError(error, 'time_slots_starts_at_ends_at_key')) {
        throw new AppException(
          ERROR_CODES.TIME_SLOT_EXISTS,
          'A time slot with the exact same start and end times already exists',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error, 'time_slots_valid_range_check')) {
        throw new AppException(
          ERROR_CODES.TIME_SLOT_INVALID_RANGE,
          'TimeSlot startsAt must be earlier than endsAt',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }
  }

  async deactivateTimeSlot(timeSlotId: string): Promise<TimeSlotResponse> {
    const existing = await this.prisma.timeSlot.findUnique({ where: { id: timeSlotId } });
    if (!existing) {
      throw new AppException(
        ERROR_CODES.TIME_SLOT_NOT_FOUND,
        'TimeSlot not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const updated = await this.prisma.timeSlot.update({
      where: { id: timeSlotId },
      data: { isActive: false },
    });
    return mapTimeSlot(updated);
  }

  async deleteTimeSlot(timeSlotId: string): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const existing = await tx.timeSlot.findUnique({ where: { id: timeSlotId } });
        if (!existing) {
          throw new AppException(
            ERROR_CODES.TIME_SLOT_NOT_FOUND,
            'TimeSlot not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const refCount = await tx.session.count({ where: { timeSlotId } });
        if (refCount > 0) {
          throw new AppException(
            ERROR_CODES.TIME_SLOT_IN_USE,
            'TimeSlot is referenced by sessions and cannot be deleted; deactivate it instead',
            HttpStatus.CONFLICT,
          );
        }

        await tx.timeSlot.delete({ where: { id: timeSlotId } });
      });
    } catch (error) {
      if (isForeignKeyConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.TIME_SLOT_IN_USE,
          'TimeSlot is referenced by sessions and cannot be deleted; deactivate it instead',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  private async assertNoActiveOverlap(
    tx: Prisma.TransactionClient,
    startSec: number,
    endSec: number,
    excludeId?: string,
  ): Promise<void> {
    const activeSlots = await tx.timeSlot.findMany({
      where: {
        isActive: true,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true, startsAt: true, endsAt: true },
    });

    for (const slot of activeSlots) {
      const otherStart = prismaTimeToSeconds(slot.startsAt);
      const otherEnd = prismaTimeToSeconds(slot.endsAt);
      if (doTimeRangesOverlap(startSec, endSec, otherStart, otherEnd)) {
        throw new AppException(
          ERROR_CODES.TIME_SLOT_OVERLAP,
          `Time slot overlaps existing active slot ${formatTimeToHHMM(slot.startsAt)}-${formatTimeToHHMM(slot.endsAt)}`,
          HttpStatus.CONFLICT,
        );
      }
    }
  }
}

import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import {
  doTimeRangesOverlap,
  formatTimeToHHMM,
  parseTimeToSeconds,
  prismaTimeToSeconds,
  timeStringToPrismaDate,
} from '../../src/common/utils/time-format.util.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { TimeSlotsService } from '../../src/time-slots/time-slots.service.js';

const SLOT_ID = '11111111-1111-4111-8111-111111111111';

function makeSlot(startsAt: string, endsAt: string, isActive = true) {
  return {
    id: SLOT_ID,
    startsAt: timeStringToPrismaDate(startsAt),
    endsAt: timeStringToPrismaDate(endsAt),
    isActive,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeLockedSlot(startsAt: string, endsAt: string, isActive = true) {
  return [
    {
      id: SLOT_ID,
      starts_at: timeStringToPrismaDate(startsAt),
      ends_at: timeStringToPrismaDate(endsAt),
      is_active: isActive,
    },
  ];
}

function makeMockPrisma(tx: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  return {
    $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    timeSlot: {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
      ...top,
    },
  } as unknown as PrismaService;
}

describe('TimeSlotsService & initial migration seed', () => {
  it('seeds the four approved back-to-back TimeSlots in the initial migration SQL', () => {
    const sql = fs.readFileSync(
      path.resolve(
        process.cwd(),
        'prisma/migrations/20261224000000_init_event_schema/migration.sql',
      ),
      'utf8',
    );
    expect(sql).toContain("TIME '14:00:00', TIME '16:00:00'");
    expect(sql).toContain("TIME '16:00:00', TIME '18:00:00'");
    expect(sql).toContain("TIME '18:00:00', TIME '20:00:00'");
    expect(sql).toContain("TIME '20:00:00', TIME '22:00:00'");
    expect(sql).toContain('time_slots_no_active_overlap_excl');
    expect(sql).toContain('ON CONFLICT ("starts_at", "ends_at") DO NOTHING');
  });

  it('rejects invalid start >= end time ranges', async () => {
    const service = new TimeSlotsService(makeMockPrisma());
    await expect(
      service.createTimeSlot({ startsAt: '18:00', endsAt: '16:00' }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.TIME_SLOT_INVALID_RANGE,
    });
  });

  it('rejects overlapping active TimeSlots and accepts adjacent non-overlapping ranges', async () => {
    expect(doTimeRangesOverlap(14 * 3600, 16 * 3600, 16 * 3600, 18 * 3600)).toBe(false);
    expect(doTimeRangesOverlap(14 * 3600, 16 * 3600, 15 * 3600, 17 * 3600)).toBe(true);

    const txOverlap = {
      timeSlot: {
        findMany: jest.fn(async () => [makeSlot('14:00', '16:00')]),
        create: jest.fn(),
      },
    };
    await expect(
      new TimeSlotsService(makeMockPrisma(txOverlap)).createTimeSlot({
        startsAt: '15:00',
        endsAt: '17:00',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.TIME_SLOT_OVERLAP,
    });

    const txAdjacent = {
      timeSlot: {
        findMany: jest.fn(async () => [makeSlot('14:00', '16:00')]),
        create: jest.fn(async () => makeSlot('16:00', '18:00')),
      },
    };
    const created = await new TimeSlotsService(makeMockPrisma(txAdjacent)).createTimeSlot({
      startsAt: '16:00',
      endsAt: '18:00',
    });
    expect(created.startsAt).toBe('16:00');
    expect(created.endsAt).toBe('18:00');
  });

  it('locks TimeSlot row FOR UPDATE and forbids changing times or deleting when referenced by sessions', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => makeLockedSlot('14:00', '16:00')),
      timeSlot: {
        update: jest.fn(),
        delete: jest.fn(),
      },
      session: { count: jest.fn(async () => 1) },
    };
    const service = new TimeSlotsService(makeMockPrisma(tx));

    await expect(
      service.updateTimeSlot(SLOT_ID, { startsAt: '14:30', endsAt: '16:30' }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.TIME_SLOT_IN_USE,
    });

    await expect(service.deleteTimeSlot(SLOT_ID)).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.TIME_SLOT_IN_USE,
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('acquires FOR UPDATE lock inside a transaction when deactivating a TimeSlot', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => makeLockedSlot('14:00', '16:00', true)),
      timeSlot: {
        update: jest.fn(async () => makeSlot('14:00', '16:00', false)),
      },
    };
    const prisma = makeMockPrisma(tx);
    const result = await new TimeSlotsService(prisma).deactivateTimeSlot(SLOT_ID);
    expect(result.isActive).toBe(false);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('filters inactive slots when listing selectable tenant slots', async () => {
    const findMany = jest.fn(async () => [makeSlot('14:00', '16:00', true)]);
    const service = new TimeSlotsService(makeMockPrisma({}, { findMany }));

    const result = await service.listActiveTimeSlots();
    expect(result).toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true } }),
    );
  });

  it('rejects HH:mm:ss, surrounding whitespace, invalid hours/minutes, and malformed strings on create/update', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => makeLockedSlot('14:00', '16:00')),
    };
    const prisma = makeMockPrisma(tx);
    const service = new TimeSlotsService(prisma);

    for (const bad of [
      '14:00:00',
      '16:00:15',
      ' 14:00',
      '14:00 ',
      '24:00',
      '14:60',
      '9:00',
      'invalid',
    ]) {
      await expect(
        service.createTimeSlot({ startsAt: bad, endsAt: '18:00' }),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        code: ERROR_CODES.TIME_SLOT_INVALID_RANGE,
      });

      await expect(
        service.createTimeSlot({ startsAt: '14:00', endsAt: bad }),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        code: ERROR_CODES.TIME_SLOT_INVALID_RANGE,
      });

      await expect(
        service.updateTimeSlot(SLOT_ID, { startsAt: bad }),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        code: ERROR_CODES.TIME_SLOT_INVALID_RANGE,
      });

      await expect(
        service.updateTimeSlot(SLOT_ID, { endsAt: bad }),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        code: ERROR_CODES.TIME_SLOT_INVALID_RANGE,
      });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('preserves internal DB time parsing and HH:mm response formatting for TIME(0) strings with seconds', async () => {
    expect(parseTimeToSeconds('14:00:00')).toBe(14 * 3600);
    expect(prismaTimeToSeconds('14:00:00')).toBe(14 * 3600);
    expect(formatTimeToHHMM('14:00:00')).toBe('14:00');
    expect(formatTimeToHHMM(timeStringToPrismaDate('16:00:00'))).toBe('16:00');

    const tx = {
      $queryRaw: jest.fn(async () => [
        { id: SLOT_ID, starts_at: '14:00:00', ends_at: '16:00:00', is_active: true },
      ]),
      session: { count: jest.fn(async () => 0) },
      timeSlot: {
        findMany: jest.fn(async () => []),
        update: jest.fn(async () => makeSlot('14:00', '16:00', false)),
      },
    };
    const updated = await new TimeSlotsService(makeMockPrisma(tx)).updateTimeSlot(SLOT_ID, {
      isActive: false,
    });
    expect(updated.startsAt).toBe('14:00');
    expect(updated.endsAt).toBe('16:00');
    expect(updated.isActive).toBe(false);
  });

  it('rejects creating an active slot overlapping an inactive slot', async () => {
    const findMany = jest.fn(async () => [makeSlot('14:00', '16:00', false)]);
    const create = jest.fn();
    const tx = { timeSlot: { findMany, create } };

    await expect(
      new TimeSlotsService(makeMockPrisma(tx)).createTimeSlot({
        startsAt: '15:00',
        endsAt: '17:00',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.TIME_SLOT_OVERLAP,
    });
    expect(findMany).toHaveBeenCalledWith(expect.not.objectContaining({ where: { isActive: true } }));
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects creating or updating an inactive slot overlapping another inactive slot', async () => {
    const otherSlotId = '22222222-2222-4222-8222-222222222222';
    const tx = {
      $queryRaw: jest.fn(async () => makeLockedSlot('10:00', '12:00', false)),
      session: { count: jest.fn(async () => 0) },
      timeSlot: {
        findMany: jest.fn(async () => [
          { ...makeSlot('14:00', '16:00', false), id: otherSlotId },
        ]),
        update: jest.fn(),
      },
    };

    await expect(
      new TimeSlotsService(makeMockPrisma(tx)).updateTimeSlot(SLOT_ID, {
        startsAt: '15:00',
        endsAt: '17:00',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.TIME_SLOT_OVERLAP,
    });
    expect(tx.timeSlot.update).not.toHaveBeenCalled();
  });

  it('excludes self when updating a slot and accepts adjacent ranges against inactive slots', async () => {
    const findMany = jest.fn(async () => [
      { ...makeSlot('16:00', '18:00', false), id: '22222222-2222-4222-8222-222222222222' },
    ]);
    const update = jest.fn(async () => makeSlot('14:00', '16:00', false));
    const tx = {
      $queryRaw: jest.fn(async () => makeLockedSlot('12:00', '14:00', false)),
      session: { count: jest.fn(async () => 0) },
      timeSlot: { findMany, update },
    };

    const updated = await new TimeSlotsService(makeMockPrisma(tx)).updateTimeSlot(SLOT_ID, {
      startsAt: '14:00',
      endsAt: '16:00',
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { not: SLOT_ID } } }),
    );
    expect(updated.startsAt).toBe('14:00');
    expect(updated.endsAt).toBe('16:00');
  });
});


import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../constants/error-codes.js';
import { AppException } from '../exceptions/app.exception.js';

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
export const STRICT_TIME_HH_MM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Validates public TimeSlot API inputs using strict 24-hour HH:mm precision.
 * Rejects seconds, surrounding whitespace, invalid hours/minutes, and malformed strings.
 */
export function parseStrictHHMMToSeconds(time: string): number {
  const match = typeof time === 'string' ? STRICT_TIME_HH_MM_PATTERN.exec(time) : null;
  if (!match) {
    throw new AppException(
      ERROR_CODES.TIME_SLOT_INVALID_RANGE,
      `Invalid time format "${time}". Expected HH:mm (24-hour, minute precision).`,
      HttpStatus.BAD_REQUEST,
    );
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 3600 + minutes * 60;
}

export function parseTimeToSeconds(time: string): number {
  const match = TIME_PATTERN.exec(time.trim());
  if (!match) {
    throw new AppException(
      ERROR_CODES.TIME_SLOT_INVALID_RANGE,
      `Invalid time format "${time}". Expected HH:mm or HH:mm:ss (24-hour).`,
      HttpStatus.BAD_REQUEST,
    );
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] ? Number(match[3]) : 0;
  return hours * 3600 + minutes * 60 + seconds;
}

export function timeStringToPrismaDate(time: string): Date {
  const totalSeconds = parseTimeToSeconds(time);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return new Date(Date.UTC(1970, 0, 1, hours, minutes, seconds));
}

export function formatTimeToHHMM(value: Date | string): string {
  if (typeof value === 'string') {
    const match = TIME_PATTERN.exec(value.trim());
    if (match) {
      return `${match[1]}:${match[2]}`;
    }
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      const hh = String(parsed.getUTCHours()).padStart(2, '0');
      const mm = String(parsed.getUTCMinutes()).padStart(2, '0');
      return `${hh}:${mm}`;
    }
    return value;
  }
  const hh = String(value.getUTCHours()).padStart(2, '0');
  const mm = String(value.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function prismaTimeToSeconds(value: Date | string): number {
  if (value instanceof Date) {
    return (
      value.getUTCHours() * 3600 +
      value.getUTCMinutes() * 60 +
      value.getUTCSeconds()
    );
  }
  return parseTimeToSeconds(value);
}

/**
 * Checks overlap between two half-open ranges [startA, endA) and [startB, endB).
 * Adjacent ranges (e.g. 14:00-16:00 and 16:00-18:00) do NOT overlap.
 */
export function doTimeRangesOverlap(
  startA: number,
  endA: number,
  startB: number,
  endB: number,
): boolean {
  return startA < endB && startB < endA;
}

export function dateStringToPrismaDate(dateStr: string): Date {
  const match = DATE_PATTERN.exec(dateStr.trim());
  if (!match) {
    throw new AppException(
      ERROR_CODES.VALIDATION_ERROR,
      `Invalid date format "${dateStr}". Expected YYYY-MM-DD.`,
      HttpStatus.BAD_REQUEST,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new AppException(
      ERROR_CODES.VALIDATION_ERROR,
      `Calendar date "${dateStr}" does not exist.`,
      HttpStatus.BAD_REQUEST,
    );
  }

  return date;
}

export function formatDateOnly(value: Date | string): string {
  if (typeof value === 'string') {
    const match = DATE_PATTERN.exec(value.trim());
    if (match) {
      return value.trim();
    }
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
    return value;
  }
  return value.toISOString().slice(0, 10);
}

export function normalizeRowLabel(label: string): string {
  return label.trim().toUpperCase();
}

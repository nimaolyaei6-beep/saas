import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../constants/error-codes.js';
import { AppException } from '../exceptions/app.exception.js';

export const MAX_PG_BIGINT = 9223372036854775807n;
const NON_NEGATIVE_INT_REGEX = /^\d+$/;

/**
 * Strictly parses a non-negative integer decimal string into a PostgreSQL BIGINT value.
 * Never converts monetary values to JavaScript number.
 */
export function parseNonNegativeBigInt(raw: string, fieldName = 'amount'): bigint {
  if (typeof raw !== 'string') {
    throw new AppException(
      ERROR_CODES.INVALID_MONEY_AMOUNT,
      `${fieldName} must be a non-negative integer decimal string`,
      HttpStatus.BAD_REQUEST,
    );
  }
  const trimmed = raw.trim();
  if (!NON_NEGATIVE_INT_REGEX.test(trimmed)) {
    throw new AppException(
      ERROR_CODES.INVALID_MONEY_AMOUNT,
      `${fieldName} must be a non-negative integer decimal string`,
      HttpStatus.BAD_REQUEST,
    );
  }
  const value = BigInt(trimmed);
  if (value < 0n || value > MAX_PG_BIGINT) {
    throw new AppException(
      ERROR_CODES.INVALID_MONEY_AMOUNT,
      `${fieldName} must be between 0 and ${MAX_PG_BIGINT.toString()}`,
      HttpStatus.BAD_REQUEST,
    );
  }
  return value;
}

export function sumBigInts(values: readonly bigint[], fieldName = 'totalAmount'): bigint {
  let total = 0n;
  for (const value of values) {
    if (value < 0n) {
      throw new AppException(
        ERROR_CODES.INVALID_MONEY_AMOUNT,
        `${fieldName} components must be non-negative`,
        HttpStatus.BAD_REQUEST,
      );
    }
    total += value;
    if (total > MAX_PG_BIGINT) {
      throw new AppException(
        ERROR_CODES.INVALID_MONEY_AMOUNT,
        `${fieldName} exceeds PostgreSQL BIGINT maximum`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }
  return total;
}

export function formatBigInt(value: bigint): string {
  return value.toString(10);
}

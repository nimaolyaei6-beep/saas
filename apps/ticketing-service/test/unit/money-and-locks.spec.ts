import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import {
  acquireSessionAdvisoryLocks,
  sortUniqueIds,
} from '../../src/common/utils/locks.util.js';
import {
  MAX_PG_BIGINT,
  formatBigInt,
  parseNonNegativeBigInt,
  sumBigInts,
} from '../../src/common/utils/money.util.js';

describe('money and advisory lock utilities', () => {
  it('parses and formats BIGINT money strings with exact precision', () => {
    expect(parseNonNegativeBigInt('0')).toBe(0n);
    expect(parseNonNegativeBigInt('9007199254740993')).toBe(9007199254740993n);
    expect(parseNonNegativeBigInt(MAX_PG_BIGINT.toString())).toBe(MAX_PG_BIGINT);
    expect(formatBigInt(9007199254740993n)).toBe('9007199254740993');
    expect(sumBigInts([9007199254740993n, 2n])).toBe(9007199254740995n);
  });

  it('rejects negative, decimal, non-string, and overflowing BIGINT values', () => {
    for (const invalid of ['-1', '10.5', '', 'abc', (MAX_PG_BIGINT + 1n).toString()]) {
      expect(() => parseNonNegativeBigInt(invalid)).toThrow(
        expect.objectContaining({
          status: HttpStatus.BAD_REQUEST,
          code: ERROR_CODES.INVALID_MONEY_AMOUNT,
        }),
      );
    }

    expect(() => sumBigInts([MAX_PG_BIGINT, 1n])).toThrow(
      expect.objectContaining({
        status: HttpStatus.BAD_REQUEST,
        code: ERROR_CODES.INVALID_MONEY_AMOUNT,
      }),
    );
  });

  it('deduplicates and sorts session IDs before acquiring advisory locks', async () => {
    const acquired: string[] = [];
    const tx = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray, id: string) => {
        expect(strings.join('')).toContain('pg_advisory_xact_lock');
        acquired.push(id);
        return [{ locked: '' }];
      }),
    } as unknown as Prisma.TransactionClient;

    const input = ['c-id', 'a-id', 'b-id', 'a-id'];
    expect(sortUniqueIds(input)).toEqual(['a-id', 'b-id', 'c-id']);

    const locked = await acquireSessionAdvisoryLocks(tx, input);
    expect(locked).toEqual(['a-id', 'b-id', 'c-id']);
    expect(acquired).toEqual(['a-id', 'b-id', 'c-id']);
  });
});

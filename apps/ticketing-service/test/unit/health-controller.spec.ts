import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { HealthController } from '../../src/health/health.controller.js';

describe('Ticketing HealthController', () => {
  it('returns 200 ok when ticketing_db is reachable and 503 degraded when unreachable', async () => {
    const makeRes = () => ({ status: jest.fn() }) as unknown as Response;

    const okPrisma = {
      checkReadiness: jest.fn(async () => true),
    } as unknown as PrismaService;
    const okRes = makeRes();
    const okBody = await new HealthController(okPrisma).check(okRes);
    expect(okBody.status).toBe('ok');
    expect(okBody.database).toBe('up');
    expect(okRes.status).not.toHaveBeenCalled();

    const downPrisma = {
      checkReadiness: jest.fn(async () => false),
    } as unknown as PrismaService;
    const downRes = makeRes();
    const downBody = await new HealthController(downPrisma).check(downRes);
    expect(downBody.status).toBe('degraded');
    expect(downBody.database).toBe('down');
    expect(downRes.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
  });
});

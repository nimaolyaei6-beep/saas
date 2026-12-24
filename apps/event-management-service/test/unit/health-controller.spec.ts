import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { HealthController } from '../../src/health/health.controller.js';

function createMockResponse() {
  let statusCode: number | undefined;
  let jsonBody: unknown;
  const res = {
    status: jest.fn((code: number) => {
      statusCode = code;
      return res;
    }),
    json: jest.fn((body: unknown) => {
      jsonBody = body;
      return res;
    }),
  };
  return {
    res: res as unknown as Response,
    getStatus: () => statusCode,
    getBody: () => jsonBody,
  };
}

describe('HealthController', () => {
  it('returns 200 ok when event_db readiness check passes', async () => {
    const prisma = { checkReadiness: jest.fn(async () => true) };
    const controller = new HealthController(prisma as unknown as PrismaService);
    const mock = createMockResponse();

    await controller.check(mock.res);

    expect(mock.getStatus()).toBe(HttpStatus.OK);
    expect(mock.getBody()).toEqual({
      status: 'ok',
      service: 'event-management-service',
      database: 'up',
    });
  });

  it('returns 503 degraded when event_db readiness check fails', async () => {
    const prisma = { checkReadiness: jest.fn(async () => false) };
    const controller = new HealthController(prisma as unknown as PrismaService);
    const mock = createMockResponse();

    await controller.check(mock.res);

    expect(mock.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(mock.getBody()).toEqual({
      status: 'degraded',
      service: 'event-management-service',
      database: 'down',
    });
  });
});

import { jest } from '@jest/globals';
import {
  type ArgumentsHost,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

// @nestjs/throttler ships CJS that require()s ESM-only @nestjs/common@12 under Jest VM modules.
class MockThrottlerException extends HttpException {
  constructor(message = 'ThrottlerException: Too Many Requests') {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}

jest.unstable_mockModule('@nestjs/throttler', () => ({
  ThrottlerException: MockThrottlerException,
}));

const { ERROR_CODES } = await import('../../src/common/constants/error-codes.js');
const { AppException } = await import('../../src/common/exceptions/app.exception.js');
const { AllExceptionsFilter } = await import(
  '../../src/common/filters/all-exceptions.filter.js'
);

function createMockHost(method = 'GET', originalUrl = '/api/v1/example') {
  let capturedStatus: number | undefined;
  let capturedBody: unknown;

  const response = {
    status: jest.fn((code: number) => {
      capturedStatus = code;
      return response;
    }),
    json: jest.fn((body: unknown) => {
      capturedBody = body;
      return response;
    }),
  };

  const request = { method, originalUrl, url: originalUrl };

  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => request,
    }),
  } as unknown as ArgumentsHost;

  return {
    host,
    getStatus: () => capturedStatus,
    getBody: () =>
      capturedBody as {
        success: false;
        error: { code: string; message: string; details?: unknown };
      },
  };
}

describe('AllExceptionsFilter HTTP 403 fallback (DEF-04)', () => {
  const filter = new AllExceptionsFilter();

  it('uses FORBIDDEN for a generic ForbiddenException without an explicit code', () => {
    const ctx = createMockHost();
    filter.catch(new ForbiddenException('Access denied'), ctx.host);

    expect(ctx.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(ctx.getBody().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(ctx.getBody().error.message).toBe('Access denied');
  });

  it('preserves explicit TENANT_ACCESS_DENIED on AppException', () => {
    const ctx = createMockHost();
    filter.catch(
      new AppException(
        ERROR_CODES.TENANT_ACCESS_DENIED,
        'You are not a member of this tenant',
        HttpStatus.FORBIDDEN,
      ),
      ctx.host,
    );

    expect(ctx.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(ctx.getBody().error.code).toBe(ERROR_CODES.TENANT_ACCESS_DENIED);
  });

  it('preserves explicit code on plain HttpException 403 body', () => {
    const ctx = createMockHost();
    filter.catch(
      new HttpException(
        {
          message: 'Role insufficient',
          code: ERROR_CODES.INSUFFICIENT_TENANT_ROLE,
        },
        HttpStatus.FORBIDDEN,
      ),
      ctx.host,
    );

    expect(ctx.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(ctx.getBody().error.code).toBe(ERROR_CODES.INSUFFICIENT_TENANT_ROLE);
  });

  it('leaves other HTTP status fallbacks unchanged', () => {
    const unauthCtx = createMockHost();
    filter.catch(new UnauthorizedException('Missing token'), unauthCtx.host);
    expect(unauthCtx.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
    expect(unauthCtx.getBody().error.code).toBe(ERROR_CODES.UNAUTHORIZED);

    const notFoundCtx = createMockHost();
    filter.catch(new NotFoundException('Missing item'), notFoundCtx.host);
    expect(notFoundCtx.getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect(notFoundCtx.getBody().error.code).toBe(ERROR_CODES.NOT_FOUND);
  });
});

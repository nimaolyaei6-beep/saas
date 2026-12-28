import { jest } from '@jest/globals';
import {
  type ArgumentsHost,
  ForbiddenException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter.js';
import { redactSensitiveText } from '../../src/common/logger/sanitized-logger.js';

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

describe('AllExceptionsFilter & log redaction', () => {
  const filter = new AllExceptionsFilter();

  it('uses generic FORBIDDEN for plain ForbiddenException', () => {
    const ctx = createMockHost();
    filter.catch(new ForbiddenException('Denied'), ctx.host);
    expect(ctx.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(ctx.getBody().error.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it('uses SERVICE_UNAVAILABLE for plain ServiceUnavailableException', () => {
    const ctx = createMockHost();
    filter.catch(new ServiceUnavailableException('Unavailable'), ctx.host);
    expect(ctx.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(ctx.getBody().error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
  });

  it('preserves explicit AppException codes', () => {
    const ctx = createMockHost();
    filter.catch(
      new AppException(ERROR_CODES.NOT_FOUND, 'Resource missing', HttpStatus.NOT_FOUND),
      ctx.host,
    );
    expect(ctx.getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect(ctx.getBody().error.code).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('maps Express entity.too.large errors to 413 PAYLOAD_TOO_LARGE envelope', () => {
    const ctx = createMockHost('PUT', '/api/v1/venues/123/seats');
    filter.catch(
      { type: 'entity.too.large', status: 413, message: 'request entity too large' },
      ctx.host,
    );
    expect(ctx.getStatus()).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(ctx.getBody().error.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);
  });

  it('redacts PostgreSQL connection strings and Bearer tokens', () => {
    expect(
      redactSensitiveText('Failed connecting to postgresql://user:pass@host:5432/event_db'),
    ).toBe('Failed connecting to postgresql://[REDACTED]');
    expect(redactSensitiveText('Header Bearer abc.def.ghi failed')).toBe(
      'Header Bearer [REDACTED] failed',
    );
  });
});

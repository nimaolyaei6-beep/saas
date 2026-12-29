import { describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { classifyUpstreamError, GatewayLogger } from '../../src/logging/gateway-logger.js';
import { resolveRequestId } from '../../src/middleware/request-id.js';

describe('resolveRequestId', () => {
  it('reuses a valid incoming request ID', () => {
    expect(resolveRequestId('req_123.abc-XYZ')).toBe('req_123.abc-XYZ');
  });

  it('generates a UUID when missing, invalid, CRLF-injected, or oversized', () => {
    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    expect(resolveRequestId(undefined)).toMatch(uuidRegex);
    expect(resolveRequestId(['a', 'b'])).toMatch(uuidRegex);
    expect(resolveRequestId('bad id with spaces')).toMatch(uuidRegex);
    expect(resolveRequestId('bad\r\nheader')).toMatch(uuidRegex);
    expect(resolveRequestId('a'.repeat(129))).toMatch(uuidRegex);
  });
});

describe('classifyUpstreamError', () => {
  it('maps timeout errors to 504 UPSTREAM_TIMEOUT', () => {
    expect(classifyUpstreamError({ code: 'ETIMEDOUT' })).toMatchObject({
      statusCode: 504,
      code: 'UPSTREAM_TIMEOUT',
      outcome: 'upstream_timeout',
    });
    expect(classifyUpstreamError({ code: 'ESOCKETTIMEDOUT' })).toMatchObject({
      statusCode: 504,
      code: 'UPSTREAM_TIMEOUT',
    });
    expect(classifyUpstreamError({ name: 'AbortError' })).toMatchObject({
      statusCode: 504,
      code: 'UPSTREAM_TIMEOUT',
    });
  });

  it('maps connection failures to 502 UPSTREAM_UNAVAILABLE', () => {
    expect(classifyUpstreamError({ code: 'ECONNREFUSED' })).toMatchObject({
      statusCode: 502,
      code: 'UPSTREAM_UNAVAILABLE',
      outcome: 'upstream_unavailable',
    });
    expect(classifyUpstreamError(new Error('socket hang up'))).toMatchObject({
      statusCode: 502,
      code: 'UPSTREAM_UNAVAILABLE',
    });
  });
});

describe('GatewayLogger', () => {
  it('emits structured JSON without sensitive fields', () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const gatewayLogger = new GatewayLogger();

    gatewayLogger.logRequest({
      requestId: 'req-1',
      method: 'GET',
      service: 'identity',
      route: '/api/v1/identity/plans',
      statusCode: 200,
      durationMs: 12.4,
      outcome: 'ok',
    });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(logSpy.mock.calls[0][0]));
    expect(parsed).toEqual({
      event: 'gateway_request',
      requestId: 'req-1',
      method: 'GET',
      service: 'identity',
      route: '/api/v1/identity/plans',
      statusCode: 200,
      durationMs: 12,
      outcome: 'ok',
    });
    logSpy.mockRestore();
  });
});

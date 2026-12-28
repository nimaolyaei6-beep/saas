import { jest } from '@jest/globals';
import { HttpStatus, type ArgumentsHost } from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter.js';
import { redactSensitiveText } from '../../src/common/logger/sanitized-logger.js';

describe('AllExceptionsFilter & log sanitization', () => {
  it('redacts PostgreSQL, AMQP, and Bearer credentials', () => {
    const input =
      'Failed postgresql://user:secret@db:5434/ticketing_db and amqp://broker:pw@rmq:5672 with Bearer eyJhbGciOiJIUzI1NiJ9.abc.def';
    const redacted = redactSensitiveText(input);
    expect(redacted).not.toContain('secret');
    expect(redacted).not.toContain('broker:pw');
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(redacted).toContain('postgresql://[REDACTED]');
    expect(redacted).toContain('amqp://[REDACTED]');
    expect(redacted).toContain('Bearer [REDACTED]');
  });

  it('maps AppException and Prisma errors cleanly', () => {
    const filter = new AllExceptionsFilter();
    const statusMock = jest.fn();
    const jsonMock = jest.fn();
    statusMock.mockReturnValue({ json: jsonMock });

    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock }),
        getRequest: () => ({ method: 'POST', originalUrl: '/api/v1/orders' }),
      }),
    } as unknown as ArgumentsHost;

    filter.catch(
      new AppException(ERROR_CODES.ORDER_EXPIRED, 'Expired', HttpStatus.CONFLICT),
      host,
    );
    expect(statusMock).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: ERROR_CODES.ORDER_EXPIRED }),
      }),
    );

    filter.catch({ code: '23514', message: 'violates check constraint' }, host);
    expect(statusMock).toHaveBeenLastCalledWith(HttpStatus.BAD_REQUEST);

    filter.catch(
      { type: 'entity.too.large', status: 413, message: 'request entity too large' },
      host,
    );
    expect(statusMock).toHaveBeenLastCalledWith(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(jsonMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: ERROR_CODES.PAYLOAD_TOO_LARGE }),
      }),
    );
  });
});

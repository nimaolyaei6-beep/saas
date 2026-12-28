import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ERROR_CODES, type ErrorCode } from '../constants/error-codes.js';
import { AppException } from '../exceptions/app.exception.js';
import { redactSensitiveText } from '../logger/sanitized-logger.js';
import { extractPrismaErrorInfo } from '../utils/prisma-error.util.js';

interface ErrorResponseBody {
  success: false;
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
  timestamp: string;
  path: string;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const path = request?.originalUrl ?? request?.url ?? '';

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ErrorCode = ERROR_CODES.INTERNAL_SERVER_ERROR;
    let message = 'An unexpected internal error occurred';
    let details: unknown;

    if (exception instanceof AppException) {
      status = exception.getStatus();
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const resBody = exception.getResponse();

      if (typeof resBody === 'string') {
        message = resBody;
      } else if (typeof resBody === 'object' && resBody !== null) {
        const body = resBody as Record<string, unknown>;
        if (Array.isArray(body.message)) {
          code = ERROR_CODES.VALIDATION_ERROR;
          message = 'Request validation failed';
          details = body.message;
        } else if (typeof body.message === 'string') {
          message = body.message;
        }
        if (typeof body.code === 'string') {
          code = body.code as ErrorCode;
        }
      }

      if (code === ERROR_CODES.INTERNAL_SERVER_ERROR) {
        if (status === HttpStatus.BAD_REQUEST) code = ERROR_CODES.VALIDATION_ERROR;
        else if (status === HttpStatus.UNAUTHORIZED) code = ERROR_CODES.UNAUTHORIZED;
        else if (status === HttpStatus.FORBIDDEN) code = ERROR_CODES.FORBIDDEN;
        else if (status === HttpStatus.NOT_FOUND) code = ERROR_CODES.NOT_FOUND;
        else if (status === HttpStatus.CONFLICT) code = ERROR_CODES.CONFLICT;
        else if (status === HttpStatus.SERVICE_UNAVAILABLE) code = ERROR_CODES.SERVICE_UNAVAILABLE;
      }
    } else if (
      typeof exception === 'object' &&
      exception !== null &&
      ((exception as { type?: unknown }).type === 'entity.too.large' ||
        (exception as { status?: unknown }).status === HttpStatus.PAYLOAD_TOO_LARGE ||
        (exception as { statusCode?: unknown }).statusCode === HttpStatus.PAYLOAD_TOO_LARGE)
    ) {
      status = HttpStatus.PAYLOAD_TOO_LARGE;
      code = ERROR_CODES.PAYLOAD_TOO_LARGE;
      message = 'Request body exceeds the maximum allowed size.';
    } else {
      const prismaInfo = extractPrismaErrorInfo(exception);
      if (prismaInfo) {
        if (prismaInfo.code === '23P01') {
          status = HttpStatus.CONFLICT;
          code = ERROR_CODES.TIME_SLOT_OVERLAP;
          message = 'The requested time slot overlaps an existing active time slot.';
        } else if (prismaInfo.code === 'P2002' || prismaInfo.code === '23505') {
          status = HttpStatus.CONFLICT;
          code = ERROR_CODES.CONFLICT;
          message = 'A record with the same unique value already exists.';
        } else if (prismaInfo.code === '23514' || prismaInfo.code === 'P2004') {
          status = HttpStatus.BAD_REQUEST;
          code = ERROR_CODES.DATABASE_CONSTRAINT_VIOLATION;
          message = 'The request violates a database integrity constraint.';
        } else if (prismaInfo.code === 'P2003' || prismaInfo.code === '23503') {
          status = HttpStatus.CONFLICT;
          code = ERROR_CODES.DATABASE_CONSTRAINT_VIOLATION;
          message = 'Operation violates a relational reference constraint.';
        } else if (prismaInfo.code === 'P2025') {
          status = HttpStatus.NOT_FOUND;
          code = ERROR_CODES.NOT_FOUND;
          message = 'Requested resource was not found.';
        }
      }

      const rawError = exception instanceof Error ? exception.message : String(exception);
      this.logger.error(
        `Unhandled exception on ${request?.method ?? 'UNKNOWN'} ${path}: ${redactSensitiveText(rawError)}`,
      );
    }

    const payload: ErrorResponseBody = {
      success: false,
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
      },
      timestamp: new Date().toISOString(),
      path,
    };

    response.status(status).json(payload);
  }
}

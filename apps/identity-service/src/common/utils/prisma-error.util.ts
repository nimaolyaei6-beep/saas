import { Prisma } from '../../../generated/prisma/client.js';

export interface PrismaErrorInfo {
  code?: string;
  target?: string;
  constraint?: string;
  rawMessage: string;
}

export function extractPrismaErrorInfo(error: unknown): PrismaErrorInfo | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = (error.meta ?? {}) as Record<string, unknown>;
    const driverError = (meta.driverAdapterError as Record<string, unknown> | undefined)
      ?.cause as Record<string, unknown> | undefined;

    const targetRaw = meta.target;
    const target = Array.isArray(targetRaw)
      ? targetRaw.map(String).join(',')
      : typeof targetRaw === 'string'
        ? targetRaw
        : typeof driverError?.constraint === 'string'
          ? driverError.constraint
          : undefined;

    const constraint =
      typeof meta.constraint === 'string'
        ? meta.constraint
        : typeof driverError?.constraint === 'string'
          ? driverError.constraint
          : target;

    return {
      code: error.code,
      target,
      constraint,
      rawMessage: error.message,
    };
  }

  if (typeof error === 'object' && error !== null) {
    const err = error as Record<string, unknown>;
    if (typeof err.code === 'string' && /^(P\d{4}|23\d{3})$/.test(err.code)) {
      const meta = (err.meta ?? {}) as Record<string, unknown>;
      return {
        code: err.code,
        target: typeof meta.target === 'string' ? meta.target : undefined,
        constraint: typeof err.constraint === 'string' ? err.constraint : undefined,
        rawMessage: typeof err.message === 'string' ? err.message : '',
      };
    }
  }

  return null;
}

export function isUniqueConstraintError(error: unknown, hint?: string): boolean {
  const info = extractPrismaErrorInfo(error);
  if (!info || (info.code !== 'P2002' && info.code !== '23505')) {
    return false;
  }
  if (!hint) {
    return true;
  }
  const haystack = `${info.target ?? ''} ${info.constraint ?? ''} ${info.rawMessage}`.toLowerCase();
  return haystack.includes(hint.toLowerCase());
}

export function isCheckConstraintError(error: unknown, hint?: string): boolean {
  const info = extractPrismaErrorInfo(error);
  if (!info) {
    return false;
  }
  const isCheck =
    info.code === '23514' ||
    info.code === 'P2004' ||
    info.rawMessage.toLowerCase().includes('violates check constraint');
  if (!isCheck) {
    return false;
  }
  if (!hint) {
    return true;
  }
  const haystack = `${info.constraint ?? ''} ${info.rawMessage}`.toLowerCase();
  return haystack.includes(hint.toLowerCase());
}

export function isRecordNotFoundError(error: unknown): boolean {
  const info = extractPrismaErrorInfo(error);
  return info?.code === 'P2025';
}

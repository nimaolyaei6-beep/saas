import { GATEWAY_SERVICES, type GatewayServiceId } from './route.types.js';

export type PathInspectionResult =
  | {
      ok: true;
      pathname: string;
      rawQuery: string;
      servicePrefix: GatewayServiceId | null;
      segments: string[];
    }
  | {
      ok: false;
      reason: 'INVALID_PATH' | 'INTERNAL_ROUTE_BLOCKED';
      sanitizedPath: string;
      message: string;
    };

const SUSPICIOUS_RAW_PATTERN =
  /(%2f|%5c|%2e|%25|%00|%0d|%0a|\\|\0|#)/i;

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

/**
 * Validates and splits a raw request URL (pathname + optional query string)
 * BEFORE Express or NestJS decodes or normalizes path segments.
 *
 * Rejects:
 * - encoded slashes (%2f), backslashes (%5c or \), encoded dots (%2e),
 *   double-encoding (%25), null bytes (%00 or \0), CR/LF (%0d/%0a), control chars
 * - malformed percent-encoding
 * - empty duplicate slashes (//)
 * - dot traversal segments (. or ..)
 * - any path containing an `internal` segment (case-insensitive) under a service namespace
 */
export function inspectAndNormalizeRequestUrl(rawUrl: string): PathInspectionResult {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.startsWith('/')) {
    return {
      ok: false,
      reason: 'INVALID_PATH',
      sanitizedPath: '/',
      message: 'Malformed request path.',
    };
  }

  const queryIndex = rawUrl.indexOf('?');
  const rawPathname = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;
  const rawQuery = queryIndex >= 0 ? rawUrl.slice(queryIndex) : '';

  const sanitizedForError = toSafeLogPath(rawPathname);

  if (rawPathname.includes('#') || CONTROL_CHAR_PATTERN.test(rawPathname)) {
    return {
      ok: false,
      reason: 'INVALID_PATH',
      sanitizedPath: sanitizedForError,
      message: 'Request path contains disallowed characters.',
    };
  }

  if (SUSPICIOUS_RAW_PATTERN.test(rawPathname)) {
    return {
      ok: false,
      reason: 'INVALID_PATH',
      sanitizedPath: sanitizedForError,
      message: 'Request path contains disallowed encoding or separator sequences.',
    };
  }

  if (rawPathname.includes('//')) {
    return {
      ok: false,
      reason: 'INVALID_PATH',
      sanitizedPath: sanitizedForError,
      message: 'Request path must not contain empty segments.',
    };
  }

  // Normalize at most one trailing slash (except root "/") for route matching.
  const trimmedPathname =
    rawPathname.length > 1 && rawPathname.endsWith('/')
      ? rawPathname.slice(0, -1)
      : rawPathname;

  const rawSegments = trimmedPathname === '/' ? [] : trimmedPathname.slice(1).split('/');

  const decodedSegments: string[] = [];
  for (const segment of rawSegments) {
    if (segment.length === 0) {
      return {
        ok: false,
        reason: 'INVALID_PATH',
        sanitizedPath: sanitizedForError,
        message: 'Request path contains empty segments.',
      };
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return {
        ok: false,
        reason: 'INVALID_PATH',
        sanitizedPath: sanitizedForError,
        message: 'Request path contains malformed percent-encoding.',
      };
    }

    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0') ||
      CONTROL_CHAR_PATTERN.test(decoded)
    ) {
      return {
        ok: false,
        reason: 'INVALID_PATH',
        sanitizedPath: sanitizedForError,
        message: 'Request path contains disallowed traversal or separator segments.',
      };
    }

    decodedSegments.push(decoded);
  }

  // Detect whether the request targets one of the 5 gateway service namespaces.
  let servicePrefix: GatewayServiceId | null = null;
  if (
    decodedSegments.length >= 3 &&
    decodedSegments[0].toLowerCase() === 'api' &&
    decodedSegments[1].toLowerCase() === 'v1'
  ) {
    const candidate = decodedSegments[2].toLowerCase();
    if ((GATEWAY_SERVICES as readonly string[]).includes(candidate)) {
      servicePrefix = candidate as GatewayServiceId;

      // Block ANY path under a service namespace containing an `internal` segment (case-insensitive).
      const hasInternalSegment = decodedSegments
        .slice(3)
        .some((seg) => seg.toLowerCase() === 'internal');
      if (hasInternalSegment) {
        return {
          ok: false,
          reason: 'INTERNAL_ROUTE_BLOCKED',
          sanitizedPath: trimmedPathname,
          message: 'Internal service routes are not accessible through the API Gateway.',
        };
      }
    }
  }

  // Preserve original encoded raw segments for matching and forwarding so upstream receives
  // intact URL encoding without double-decoding.
  return {
    ok: true,
    pathname: trimmedPathname,
    rawQuery,
    servicePrefix,
    segments: rawSegments,
  };
}

/**
 * Strips query string, fragments, and control characters for safe error responses and logs.
 */
export function toSafeLogPath(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return '/';
  }
  const qIdx = rawUrl.indexOf('?');
  const hIdx = rawUrl.indexOf('#');
  let end = rawUrl.length;
  if (qIdx >= 0 && qIdx < end) end = qIdx;
  if (hIdx >= 0 && hIdx < end) end = hIdx;
  const cleaned = rawUrl.slice(0, end).replace(/[\x00-\x1f\x7f]/g, '');
  if (!cleaned.startsWith('/')) {
    return '/';
  }
  return cleaned.length > 256 ? `${cleaned.slice(0, 256)}...` : cleaned;
}

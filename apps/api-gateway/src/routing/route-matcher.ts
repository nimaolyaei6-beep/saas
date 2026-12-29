import type {
  CompiledGatewayRoute,
  GatewayHttpMethod,
  GatewayRouteDefinition,
  MatchedGatewayRoute,
} from './route.types.js';
import { HTTP_METHODS } from './route.types.js';

function splitPath(pathname: string): string[] {
  if (pathname === '/') {
    return [];
  }
  const trimmed = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return trimmed.slice(1).split('/');
}

function isParamSegment(segment: string): boolean {
  return segment.startsWith(':') && segment.length > 1;
}

/**
 * Deterministic allowlist route matcher.
 *
 * Static literal segments ALWAYS take strictly higher priority than `:param` segments
 * regardless of registration order, ensuring e.g. `/tenants/mine` never gets shadowed
 * by `/tenants/:tenantId`.
 */
export class RouteMatcher {
  private readonly routesByMethod: Map<GatewayHttpMethod, CompiledGatewayRoute[]> = new Map();

  constructor(registry: readonly GatewayRouteDefinition[]) {
    for (const method of HTTP_METHODS) {
      this.routesByMethod.set(method, []);
    }

    const seenKeys = new Set<string>();

    for (const entry of registry) {
      const segments = splitPath(entry.gatewayPath);
      const upstreamSegments = splitPath(entry.upstreamPath);

      if (
        !entry.upstreamPath.startsWith('/api/v1/') ||
        entry.upstreamPath.startsWith('/api/v1/api/v1/')
      ) {
        throw new Error(
          `Invalid upstreamPath "${entry.upstreamPath}" for ${entry.method} ${entry.gatewayPath}. Must start with exactly one "/api/v1/".`,
        );
      }

      if (segments.some((seg) => seg.toLowerCase() === 'internal')) {
        throw new Error(
          `Forbidden internal route in registry: ${entry.method} ${entry.gatewayPath}`,
        );
      }

      if (upstreamSegments.some((seg) => seg.toLowerCase() === 'internal')) {
        throw new Error(
          `Forbidden internal upstream route in registry: ${entry.method} ${entry.upstreamPath}`,
        );
      }

      // Canonical key treats all :param names equivalently to catch shadowed duplicates.
      const canonical = segments.map((s) => (isParamSegment(s) ? ':' : s)).join('/');
      const key = `${entry.method} /${canonical}`;
      if (seenKeys.has(key)) {
        throw new Error(
          `Duplicate route definition detected in registry: ${entry.method} ${entry.gatewayPath}`,
        );
      }
      seenKeys.add(key);

      const paramNames = segments
        .filter(isParamSegment)
        .map((seg) => seg.slice(1));

      this.routesByMethod.get(entry.method)!.push({
        ...entry,
        segments,
        paramNames,
        upstreamSegments,
      });
    }

    // Sort routes within each HTTP method so static segments always win over :param segments.
    for (const list of this.routesByMethod.values()) {
      list.sort(compareRouteSpecificity);
    }
  }

  match(methodRaw: string, rawSegments: readonly string[]): MatchedGatewayRoute | null {
    const method = methodRaw.toUpperCase() as GatewayHttpMethod;
    const candidates = this.routesByMethod.get(method);
    if (!candidates) {
      return null;
    }

    for (const candidate of candidates) {
      if (candidate.segments.length !== rawSegments.length) {
        continue;
      }

      const params: Record<string, string> = {};
      let matched = true;

      for (let i = 0; i < candidate.segments.length; i++) {
        const patternSeg = candidate.segments[i];
        const actualSeg = rawSegments[i];

        if (isParamSegment(patternSeg)) {
          if (actualSeg.length === 0) {
            matched = false;
            break;
          }
          params[patternSeg.slice(1)] = actualSeg;
        } else if (patternSeg !== actualSeg) {
          matched = false;
          break;
        }
      }

      if (matched) {
        const upstreamPathname =
          '/' +
          candidate.upstreamSegments
            .map((seg) => (isParamSegment(seg) ? params[seg.slice(1)] : seg))
            .join('/');

        return {
          route: candidate,
          upstreamPathname,
          params,
        };
      }
    }

    return null;
  }
}

function compareRouteSpecificity(a: CompiledGatewayRoute, b: CompiledGatewayRoute): number {
  const minLen = Math.min(a.segments.length, b.segments.length);
  for (let i = 0; i < minLen; i++) {
    const aIsParam = isParamSegment(a.segments[i]);
    const bIsParam = isParamSegment(b.segments[i]);
    if (aIsParam !== bIsParam) {
      return aIsParam ? 1 : -1;
    }
  }
  // Fewer parameters first, then lexicographical order for determinism.
  if (a.paramNames.length !== b.paramNames.length) {
    return a.paramNames.length - b.paramNames.length;
  }
  return a.gatewayPath.localeCompare(b.gatewayPath);
}

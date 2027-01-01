import { describe, expect, it } from '@jest/globals';
import { inspectAndNormalizeRequestUrl } from '../../src/routing/path-security.js';
import { RouteMatcher } from '../../src/routing/route-matcher.js';
import { ROUTE_REGISTRY } from '../../src/routing/routes.registry.js';

describe('inspectAndNormalizeRequestUrl', () => {
  it('blocks all five internal endpoints under their service namespaces', () => {
    const blockedUrls = [
      '/api/v1/identity/internal/tenants/tenant-1/context',
      '/api/v1/event-management/internal/sessions/session-1/ticketing-context',
      '/api/v1/ticketing/internal/sessions/inventory',
      '/api/v1/ticketing/internal/sessions/close-sales',
      '/api/v1/ticketing/internal/sessions/session-1/retire-inventory',
      // Case-insensitive and nested internal segment variations
      '/api/v1/IDENTITY/INTERNAL/tenants/tenant-1/context',
      '/api/v1/ticketing/Internal/sessions/inventory',
      '/api/v1/audience/foo/internal/bar',
      '/api/v1/notification/internal/health',
    ];

    for (const url of blockedUrls) {
      const result = inspectAndNormalizeRequestUrl(url);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe('INTERNAL_ROUTE_BLOCKED');
      }
    }
  });

  it('rejects encoded separators, traversal attempts, double encoding, backslashes, and malformed encoding', () => {
    const suspiciousUrls = [
      '/api/v1/identity/%69nternal/tenants/1/context/../x',
      '/api/v1/identity/internal%2ftenants/1/context',
      '/api/v1/identity/internal%2Ftenants/1/context',
      '/api/v1/identity/plans%5c..%5cinternal',
      '/api/v1/identity/plans\\..\\internal',
      '/api/v1/identity/%2e%2e/internal/tenants/1/context',
      '/api/v1/identity/%252f/internal',
      '/api/v1/identity/plans%00',
      '/api/v1/identity/plans%0d%0a',
      '/api/v1/identity/plans#fragment',
      '/api/v1/identity//internal/tenants/1/context',
      '/api/v1/identity/plans/./other',
      '/api/v1/identity/plans/../internal',
      '/api/v1/identity/%ZZ',
      'no-leading-slash',
    ];

    for (const url of suspiciousUrls) {
      const result = inspectAndNormalizeRequestUrl(url);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe('INVALID_PATH');
      }
    }
  });

  it('preserves raw query string and normalizes a single trailing slash', () => {
    const result = inspectAndNormalizeRequestUrl(
      '/api/v1/event-management/public/events/?city=Tehran&tag=music&tag=live',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pathname).toBe('/api/v1/event-management/public/events');
      expect(result.rawQuery).toBe('?city=Tehran&tag=music&tag=live');
      expect(result.servicePrefix).toBe('event-management');
    }
  });
});

describe('RouteMatcher', () => {
  const matcher = new RouteMatcher(ROUTE_REGISTRY);

  it('matches static routes strictly before dynamic :param routes', () => {
    const mine = matcher.match('GET', ['api', 'v1', 'identity', 'tenants', 'mine']);
    expect(mine).not.toBeNull();
    expect(mine?.route.gatewayPath).toBe('/api/v1/identity/tenants/mine');
    expect(mine?.upstreamPathname).toBe('/api/v1/tenants/mine');

    const byId = matcher.match('GET', ['api', 'v1', 'identity', 'tenants', 'abc-123']);
    expect(byId).not.toBeNull();
    expect(byId?.route.gatewayPath).toBe('/api/v1/identity/tenants/:tenantId');
    expect(byId?.upstreamPathname).toBe('/api/v1/tenants/abc-123');

    const unread = matcher.match('GET', ['api', 'v1', 'notification', 'notifications', 'unread']);
    expect(unread?.route.gatewayPath).toBe('/api/v1/notification/notifications/unread');
    expect(unread?.upstreamPathname).toBe('/api/v1/notifications/unread');
  });

  it('rewrites deep multi-parameter routes with exactly one /api/v1 prefix and rejects removed delivery-attempts route', () => {
    const match = matcher.match('GET', [
      'api',
      'v1',
      'audience',
      'tenants',
      't-1',
      'campaigns',
      'c-2',
      'recipients',
    ]);
    expect(match?.route.service).toBe('audience');
    expect(match?.upstreamPathname).toBe('/api/v1/tenants/t-1/campaigns/c-2/recipients');

    expect(
      matcher.match('GET', [
        'api',
        'v1',
        'notification',
        'tenants',
        't-1',
        'campaigns',
        'c-2',
        'recipients',
        'u-3',
        'delivery-attempts',
      ]),
    ).toBeNull();
  });

  it('rejects unknown paths and wrong HTTP methods', () => {
    expect(matcher.match('DELETE', ['api', 'v1', 'identity', 'auth', 'login'])).toBeNull();
    expect(matcher.match('GET', ['api', 'v1', 'identity', 'health'])).toBeNull();
    expect(matcher.match('GET', ['api', 'v1', 'identity', 'docs'])).toBeNull();
    expect(matcher.match('GET', ['api', 'v1', 'unknown', 'foo'])).toBeNull();
  });

  it('throws when constructing with duplicate or internal or double-prefixed routes', () => {
    expect(
      () =>
        new RouteMatcher([
          {
            service: 'identity',
            method: 'GET',
            gatewayPath: '/api/v1/identity/tenants/:a',
            upstreamPath: '/api/v1/tenants/:a',
            sourceController: 'C1',
            authMode: 'JWT',
            authorization: 'JWT',
            summary: 'one',
          },
          {
            service: 'identity',
            method: 'GET',
            gatewayPath: '/api/v1/identity/tenants/:b',
            upstreamPath: '/api/v1/tenants/:b',
            sourceController: 'C2',
            authMode: 'JWT',
            authorization: 'JWT',
            summary: 'dup',
          },
        ]),
    ).toThrow(/Duplicate/);

    expect(
      () =>
        new RouteMatcher([
          {
            service: 'identity',
            method: 'POST',
            gatewayPath: '/api/v1/identity/internal/tenants/:id/context',
            upstreamPath: '/api/v1/internal/tenants/:id/context',
            sourceController: 'InternalController',
            authMode: 'PUBLIC',
            authorization: 'internal',
            summary: 'forbidden',
          },
        ]),
    ).toThrow(/internal/i);

    expect(
      () =>
        new RouteMatcher([
          {
            service: 'identity',
            method: 'GET',
            gatewayPath: '/api/v1/identity/plans',
            upstreamPath: '/api/v1/api/v1/plans',
            sourceController: 'PlansController',
            authMode: 'PUBLIC',
            authorization: 'public',
            summary: 'bad prefix',
          },
        ]),
    ).toThrow(/upstreamPath/);
  });
});

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import { GATEWAY_SERVICES, type GatewayServiceId } from '../../src/routing/route.types.js';
import { ROUTE_REGISTRY } from '../../src/routing/routes.registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MONOREPO_ROOT = path.resolve(__dirname, '../../../..');

const SERVICE_DIRS: Record<GatewayServiceId, string> = {
  identity: 'apps/identity-service/src',
  'event-management': 'apps/event-management-service/src',
  ticketing: 'apps/ticketing-service/src',
  audience: 'apps/audience-marketing-service/src',
  notification: 'apps/notification-service/src',
};

const EXPECTED_INTERNAL_ENDPOINTS = [
  'identity POST /api/v1/internal/tenants/:tenantId/context',
  'identity POST /api/v1/internal/users/batch-lookup',
  'event-management GET /api/v1/internal/sessions/:sessionId/ticketing-context',
  'event-management POST /api/v1/internal/sessions/batch-metadata',
  'event-management POST /api/v1/internal/sessions/tenant-by-date-range',
  'ticketing PUT /api/v1/internal/sessions/inventory',
  'ticketing POST /api/v1/internal/sessions/close-sales',
  'ticketing POST /api/v1/internal/sessions/:sessionId/retire-inventory',
  'ticketing GET /api/v1/internal/sessions/:sessionId/inventory-summary',
  'ticketing POST /api/v1/internal/sessions/inventory-summary',
  'ticketing POST /api/v1/internal/sessions/:sessionId/update-gate/acquire',
  'ticketing POST /api/v1/internal/sessions/:sessionId/update-gate/sync-revision',
  'ticketing POST /api/v1/internal/sessions/:sessionId/update-gate/release',
];

function collectControllerFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectControllerFiles(full));
    } else if (entry.name.endsWith('.controller.ts')) {
      results.push(full);
    }
  }
  return results.sort();
}

function discoverControllerRoutes(serviceId: GatewayServiceId): Array<{
  service: GatewayServiceId;
  method: string;
  path: string;
  controller: string;
}> {
  const dir = path.join(MONOREPO_ROOT, SERVICE_DIRS[serviceId]);
  const files = collectControllerFiles(dir);
  const discovered: Array<{
    service: GatewayServiceId;
    method: string;
    path: string;
    controller: string;
  }> = [];

  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    let pendingClassDecs: string[] = [];
    let currentClass: { name: string; prefix: string; braceStart: number } | null = null;
    let braceDepth = 0;

    for (const raw of lines) {
      const line = raw.trim();
      if (!currentClass) {
        if (line.startsWith('@')) {
          pendingClassDecs.push(line);
        } else if (line.startsWith('export class ')) {
          const name = line.match(/export class (\w+)/)?.[1] ?? 'Unknown';
          const ctrlLine = pendingClassDecs.find((d) => d.startsWith('@Controller('));
          const prefix = ctrlLine
            ? (ctrlLine.match(/@Controller\(([^)]*)\)/)?.[1] ?? '')
                .replace(/['"`]/g, '')
                .trim()
            : '';
          currentClass = { name, prefix, braceStart: braceDepth };
          pendingClassDecs = [];
        }
      } else {
        const hm = line.match(/^@(Get|Post|Put|Patch|Delete)\(([^)]*)\)/);
        if (hm) {
          const method = hm[1].toUpperCase();
          const subPath = hm[2].replace(/['"`]/g, '').trim();
          const joined = [currentClass.prefix, subPath].filter(Boolean).join('/');
          discovered.push({
            service: serviceId,
            method,
            path: `/${joined}`,
            controller: currentClass.name,
          });
        }
      }

      for (const ch of raw) {
        if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth--;
      }
      if (currentClass && braceDepth === currentClass.braceStart && raw.includes('}')) {
        currentClass = null;
        pendingClassDecs = [];
      }
    }
  }

  return discovered;
}

describe('ROUTE_REGISTRY', () => {
  it('contains exactly 87 externally routable routes across the 5 services', () => {
    expect(ROUTE_REGISTRY.length).toBe(87);

    const counts: Record<string, number> = {};
    for (const route of ROUTE_REGISTRY) {
      counts[route.service] = (counts[route.service] ?? 0) + 1;
    }

    expect(counts).toEqual({
      identity: 20,
      'event-management': 40,
      ticketing: 9,
      audience: 15,
      notification: 3,
    });
  });

  it('has valid destinations, unique canonical method+path keys, and single /api/v1 prefixes', () => {
    const seen = new Set<string>();

    for (const route of ROUTE_REGISTRY) {
      expect(GATEWAY_SERVICES).toContain(route.service);
      expect(route.gatewayPath.startsWith(`/api/v1/${route.service}/`)).toBe(true);
      expect(route.upstreamPath.startsWith('/api/v1/')).toBe(true);
      expect(route.upstreamPath.startsWith('/api/v1/api/v1/')).toBe(false);
      expect(route.gatewayPath).toBe(
        `/api/v1/${route.service}${route.upstreamPath.slice('/api/v1'.length)}`,
      );

      const canonical = route.gatewayPath
        .split('/')
        .map((seg) => (seg.startsWith(':') ? ':' : seg))
        .join('/');
      const key = `${route.method} ${canonical}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it('excludes all 5 health endpoints and all 10 internal endpoints', () => {
    for (const route of ROUTE_REGISTRY) {
      expect(route.upstreamPath).not.toBe('/api/v1/health');
      expect(route.gatewayPath.toLowerCase()).not.toContain('/internal/');
      expect(route.upstreamPath.toLowerCase()).not.toContain('/internal/');
    }
  });

  it('matches the actual microservice controller decorators on disk (102 total = 5 health + 10 internal + 87 external)', () => {
    const actualHealth: string[] = [];
    const actualInternal: string[] = [];
    const actualExternal: string[] = [];

    for (const serviceId of GATEWAY_SERVICES) {
      const routes = discoverControllerRoutes(serviceId);
      for (const r of routes) {
        if (r.path === '/health') {
          actualHealth.push(`${r.service} ${r.method} ${r.path}`);
        } else if (r.path.startsWith('/internal/')) {
          actualInternal.push(`${r.service} ${r.method} /api/v1${r.path}`);
        } else {
          actualExternal.push(`${r.service} ${r.method} /api/v1${r.path}`);
        }
      }
    }

    expect(actualHealth.length).toBe(5);
    expect(actualInternal.sort()).toEqual([...EXPECTED_INTERNAL_ENDPOINTS].sort());
    expect(actualExternal.length).toBe(87);

    const registeredKeys = ROUTE_REGISTRY.map(
      (r) => `${r.service} ${r.method} ${r.upstreamPath}`,
    ).sort();
    expect(registeredKeys).toEqual(actualExternal.sort());
  });

  it('keeps GET /api/v1/event-management/venues/catalog marked as JWT-protected (not public)', () => {
    const route = ROUTE_REGISTRY.find(
      (r) =>
        r.method === 'GET' && r.gatewayPath === '/api/v1/event-management/venues/catalog',
    );
    expect(route).toBeDefined();
    expect(route?.authMode).toBe('JWT');
    expect(route?.sourceController).toBe('VenueCatalogController');
  });

  it('registers exact expected public routes only', () => {
    const publicRoutes = ROUTE_REGISTRY.filter((r) => r.authMode === 'PUBLIC')
      .map((r) => `${r.method} ${r.gatewayPath}`)
      .sort();

    expect(publicRoutes).toEqual(
      [
        'GET /api/v1/event-management/public/events',
        'GET /api/v1/event-management/public/events/cities',
        'GET /api/v1/event-management/public/events/posters/:posterKey',
        'GET /api/v1/event-management/public/events/:eventId',
        'GET /api/v1/event-management/public/events/:eventId/sessions',
        'GET /api/v1/identity/plans',
        'GET /api/v1/ticketing/public/sessions/:sessionId/seats',
        'POST /api/v1/identity/auth/login',
        'POST /api/v1/identity/auth/register',
      ].sort(),
    );
  });

  it('excludes the prohibited organizer delivery-attempts route while keeping required notification routes', () => {
    const prohibitedPath =
      '/api/v1/notification/tenants/:tenantId/campaigns/:campaignId/recipients/:recipientUserId/delivery-attempts';
    expect(ROUTE_REGISTRY.some((r) => r.gatewayPath === prohibitedPath)).toBe(false);
    expect(ROUTE_REGISTRY.some((r) => r.gatewayPath.includes('delivery-attempts'))).toBe(false);
    expect(
      ROUTE_REGISTRY.some((r) => r.sourceController === 'OrganizerDeliveryHistoryController'),
    ).toBe(false);

    const notificationRoutes = ROUTE_REGISTRY.filter((r) => r.service === 'notification')
      .map((r) => `${r.method} ${r.gatewayPath}`)
      .sort();
    expect(notificationRoutes).toEqual(
      [
        'GET /api/v1/notification/notifications',
        'GET /api/v1/notification/notifications/unread',
        'PATCH /api/v1/notification/notifications/:notificationId/read',
      ].sort(),
    );
  });
});

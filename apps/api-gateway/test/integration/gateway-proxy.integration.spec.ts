import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import { createGatewayApp } from '../../src/bootstrap.js';

interface RawHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  body: any;
}

function sendRawRequest(
  baseUrl: string,
  method: string,
  rawPath: string,
  options?: { headers?: Record<string, string>; body?: string },
): Promise<RawHttpResponse> {
  const parsed = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        method: method.toUpperCase(),
        path: rawPath,
        headers: options?.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: any = null;
          if (text && (res.headers['content-type'] ?? '').includes('application/json')) {
            try {
              body = JSON.parse(text);
            } catch {
              body = null;
            }
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, body });
        });
      },
    );
    req.on('error', reject);
    if (options?.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

interface RecordedRequest {
  service: string;
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function startFakeUpstream(
  serviceName: string,
  handler: (req: RecordedRequest, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; url: string; recorded: RecordedRequest[]; close: () => Promise<void> }> {
  const recorded: RecordedRequest[] = [];
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const record: RecordedRequest = {
          service: serviceName,
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        recorded.push(record);
        handler(record, res);
      });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        recorded,
        close: () => new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res()))),
      });
    });
  });
}

async function getClosedPortUrl(): Promise<string> {
  const temp = http.createServer();
  await new Promise<void>((resolve) => temp.listen(0, '127.0.0.1', resolve));
  const { port } = temp.address() as AddressInfo;
  await new Promise<void>((resolve) => temp.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

describe('API Gateway proxy integration', () => {
  const savedEnv = { ...process.env };
  let app: INestApplication;
  let gatewayBaseUrl: string;

  let identity: Awaited<ReturnType<typeof startFakeUpstream>>;
  let eventMgmt: Awaited<ReturnType<typeof startFakeUpstream>>;
  let ticketing: Awaited<ReturnType<typeof startFakeUpstream>>;
  let audience: Awaited<ReturnType<typeof startFakeUpstream>>;
  let notification: Awaited<ReturnType<typeof startFakeUpstream>>;

  const clearRecorded = () => {
    identity.recorded.length = 0;
    eventMgmt.recorded.length = 0;
    ticketing.recorded.length = 0;
    audience.recorded.length = 0;
    notification.recorded.length = 0;
  };

  beforeAll(async () => {
    identity = await startFakeUpstream('identity', (req, res) => {
      if (req.url.startsWith('/api/v1/auth/me') && !req.headers.authorization) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'Authentication token is required' },
            timestamp: '2026-01-01T00:00:00.000Z',
            path: req.url,
          }),
        );
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-upstream-service': 'identity',
      });
      res.end(JSON.stringify({ ok: true, service: 'identity', url: req.url, method: req.method, body: req.body }));
    });

    eventMgmt = await startFakeUpstream('event-management', (req, res) => {
      if (req.url.startsWith('/api/v1/venues/catalog') && !req.headers.authorization) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'Authentication token is required' },
            timestamp: '2026-01-01T00:00:00.000Z',
            path: req.url,
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-service': 'event-management' });
      res.end(JSON.stringify({ ok: true, service: 'event-management', url: req.url, method: req.method }));
    });

    ticketing = await startFakeUpstream('ticketing', (req, res) => {
      if (req.url.includes('slow-timeout')) {
        // Intentionally hang past API_GATEWAY_TIMEOUT_MS
        return;
      }
      if (req.url.startsWith('/api/v1/orders/') && req.url.endsWith('/pay')) {
        res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-service': 'ticketing' });
        res.end(
          JSON.stringify({
            ok: true,
            service: 'ticketing',
            url: req.url,
            mockOutcome: req.headers['x-mock-payment-outcome'] ?? null,
            body: req.body,
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-service': 'ticketing' });
      res.end(JSON.stringify({ ok: true, service: 'ticketing', url: req.url, method: req.method }));
    });

    audience = await startFakeUpstream('audience', (req, res) => {
      if (req.method === 'DELETE' && req.url.includes('/segments/')) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-service': 'audience' });
      res.end(JSON.stringify({ ok: true, service: 'audience', url: req.url, method: req.method }));
    });

    notification = await startFakeUpstream('notification', (req, res) => {
      if (req.url.includes('upstream-error')) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: false,
            error: { code: 'SERVICE_UNAVAILABLE', message: 'Custom downstream error' },
            timestamp: '2026-01-01T00:00:00.000Z',
            path: req.url,
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-service': 'notification' });
      res.end(JSON.stringify({ ok: true, service: 'notification', url: req.url, method: req.method }));
    });

    process.env.NODE_ENV = 'test';
    process.env.API_GATEWAY_PORT = '3000';
    process.env.API_GATEWAY_TIMEOUT_MS = '300';
    process.env.API_GATEWAY_IDENTITY_URL = identity.url;
    process.env.API_GATEWAY_EVENT_MANAGEMENT_URL = eventMgmt.url;
    process.env.API_GATEWAY_TICKETING_URL = ticketing.url;
    process.env.API_GATEWAY_AUDIENCE_URL = audience.url;
    process.env.API_GATEWAY_NOTIFICATION_URL = notification.url;
    process.env.CORS_ORIGINS = 'https://frontend.example.com,http://localhost:5173';
    process.env.SWAGGER_ENABLED = 'true';

    app = await createGatewayApp();
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as AddressInfo;
    gatewayBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(() => {
    clearRecorded();
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([
      identity?.close(),
      eventMgmt?.close(),
      ticketing?.close(),
      audience?.close(),
      notification?.close(),
    ]);
    process.env = savedEnv;
  });

  it('serves GET /health independently without JWT', async () => {
    const res = await sendRawRequest(gatewayBaseUrl, 'GET', '/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('api-gateway');
    expect(res.headers['x-request-id']).toBeDefined();
    expect(identity.recorded.length).toBe(0);
  });

  it('routes representative requests to all 5 services with exact single /api/v1 rewrite, query params, and bodies', async () => {
    // Identity POST (public login, body preserved)
    const loginPayload = JSON.stringify({ phone: '+989120000000', password: 'secret' });
    const idRes = await sendRawRequest(gatewayBaseUrl, 'POST', '/api/v1/identity/auth/login', {
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'req-login-001',
      },
      body: loginPayload,
    });
    expect(idRes.status).toBe(200);
    expect(idRes.headers['x-upstream-service']).toBe('identity');
    expect(idRes.headers['x-request-id']).toBe('req-login-001');
    expect(idRes.body.url).toBe('/api/v1/auth/login');
    expect(idRes.body.body).toBe(loginPayload);
    expect(identity.recorded[0].headers['x-request-id']).toBe('req-login-001');

    // Event Management GET (public, repeated query params)
    const evRes = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/event-management/public/events?city=Tehran&tag=music&tag=rock',
    );
    expect(evRes.status).toBe(200);
    expect(evRes.headers['x-upstream-service']).toBe('event-management');
    expect(evRes.body.url).toBe('/api/v1/public/events?city=Tehran&tag=music&tag=rock');

    // Ticketing GET (public seats)
    const tkRes = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/ticketing/public/sessions/sess-123/seats',
    );
    expect(tkRes.status).toBe(200);
    expect(tkRes.body.url).toBe('/api/v1/public/sessions/sess-123/seats');

    // Audience GET (nested tenant route)
    const auRes = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/audience/tenants/t-1/campaigns?page=2&limit=10',
      { headers: { Authorization: 'Bearer token-abc' } },
    );
    expect(auRes.status).toBe(200);
    expect(auRes.body.url).toBe('/api/v1/tenants/t-1/campaigns?page=2&limit=10');
    expect(audience.recorded[0].headers.authorization).toBe('Bearer token-abc');

    // Prohibited organizer delivery-attempt history route must NOT be proxied
    const blockedNtRes = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/notification/tenants/t1/campaigns/c2/recipients/u3/delivery-attempts',
      { headers: { Authorization: 'Bearer token-xyz' } },
    );
    expect(blockedNtRes.status).toBe(404);
    expect(notification.recorded).toHaveLength(0);

    // Valid customer notification route still proxies
    const ntRes = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/notification/notifications',
      { headers: { Authorization: 'Bearer token-xyz' } },
    );
    expect(ntRes.status).toBe(200);
    expect(ntRes.body.url).toBe('/api/v1/notifications');
    expect(notification.recorded[0].headers.authorization).toBe('Bearer token-xyz');
  });

  it('matches static routes (/tenants/mine, /notifications/unread) before dynamic params', async () => {
    const mineRes = await sendRawRequest(gatewayBaseUrl, 'GET', '/api/v1/identity/tenants/mine');
    expect(mineRes.status).toBe(200);
    expect(mineRes.body.url).toBe('/api/v1/tenants/mine');

    const unreadRes = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/notification/notifications/unread',
    );
    expect(unreadRes.status).toBe(200);
    expect(unreadRes.body.url).toBe('/api/v1/notifications/unread');
  });

  it('handles 204 No Content and preserves upstream 4xx/5xx error envelopes verbatim', async () => {
    const delRes = await sendRawRequest(
      gatewayBaseUrl,
      'DELETE',
      '/api/v1/audience/tenants/t-1/segments/seg-1',
    );
    expect(delRes.status).toBe(204);

    const errRes = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/notification/notifications?trigger=upstream-error',
    );
    expect(errRes.status).toBe(503);
    expect(errRes.body).toEqual({
      success: false,
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Custom downstream error' },
      timestamp: '2026-01-01T00:00:00.000Z',
      path: '/api/v1/notifications?trigger=upstream-error',
    });
  });

  it('preserves auth behavior: protected routes return upstream 401, venues/catalog is NOT public, Authorization forwarded unchanged', async () => {
    const meRes = await sendRawRequest(gatewayBaseUrl, 'GET', '/api/v1/identity/auth/me');
    expect(meRes.status).toBe(401);
    expect(identity.recorded.length).toBe(1);

    const catalogNoAuth = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/event-management/venues/catalog',
    );
    expect(catalogNoAuth.status).toBe(401);
    expect(eventMgmt.recorded.length).toBe(1);

    const catalogWithAuth = await sendRawRequest(
      gatewayBaseUrl,
      'GET',
      '/api/v1/event-management/venues/catalog',
      { headers: { Authorization: 'Bearer valid-jwt-token' } },
    );
    expect(catalogWithAuth.status).toBe(200);
    expect(eventMgmt.recorded[1].headers.authorization).toBe('Bearer valid-jwt-token');
    expect(eventMgmt.recorded[1].headers['x-user-id']).toBeUndefined();
    expect(eventMgmt.recorded[1].headers['x-tenant-role']).toBeUndefined();
  });

  it('forwards x-mock-payment-outcome unchanged to ticketing-service', async () => {
    const payRes = await sendRawRequest(
      gatewayBaseUrl,
      'POST',
      '/api/v1/ticketing/orders/ord-99/pay',
      {
        headers: {
          'content-type': 'application/json',
          Authorization: 'Bearer payer-token',
          'x-mock-payment-outcome': 'FAIL',
        },
        body: JSON.stringify({ method: 'MOCK' }),
      },
    );

    expect(payRes.status).toBe(200);
    expect(payRes.body.mockOutcome).toBe('FAIL');
    expect(ticketing.recorded[0].headers['x-mock-payment-outcome']).toBe('FAIL');
  });

  it('blocks all 5 internal endpoints, bypass variations, and strips x-internal-service-key', async () => {
    const blocked = [
      { method: 'POST', path: '/api/v1/identity/internal/tenants/t1/context' },
      {
        method: 'GET',
        path: '/api/v1/event-management/internal/sessions/s1/ticketing-context',
      },
      { method: 'PUT', path: '/api/v1/ticketing/internal/sessions/inventory' },
      { method: 'POST', path: '/api/v1/ticketing/internal/sessions/close-sales' },
      {
        method: 'POST',
        path: '/api/v1/ticketing/internal/sessions/s1/retire-inventory',
      },
      { method: 'POST', path: '/api/v1/IDENTITY/INTERNAL/tenants/t1/context' },
    ];

    for (const item of blocked) {
      const res = await sendRawRequest(gatewayBaseUrl, item.method, item.path, {
        headers: { 'x-internal-service-key': 'super-secret-attempt' },
      });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN_INTERNAL_ROUTE');
    }

    for (const rawPath of [
      '/api/v1/identity/internal%2ftenants/t1/context',
      '/api/v1/identity/%2e%2e/internal/tenants/t1/context',
      '/api/v1/identity//internal/tenants/t1/context',
    ]) {
      const encodedRes = await sendRawRequest(gatewayBaseUrl, 'POST', rawPath);
      expect(encodedRes.status).toBe(400);
      expect(encodedRes.body.error.code).toBe('INVALID_REQUEST_PATH');
    }

    expect(identity.recorded.length).toBe(0);
    expect(eventMgmt.recorded.length).toBe(0);
    expect(ticketing.recorded.length).toBe(0);

    // Also verify x-internal-service-key is stripped even on valid external routes
    await sendRawRequest(gatewayBaseUrl, 'GET', '/api/v1/identity/plans', {
      headers: { 'x-internal-service-key': 'should-never-forward' },
    });
    expect(identity.recorded.length).toBe(1);
    expect(identity.recorded[0].headers['x-internal-service-key']).toBeUndefined();
  });

  it('rejects unknown paths, wrong methods, downstream /health and /docs without calling upstreams', async () => {
    for (const p of [
      '/api/v1/identity/health',
      '/api/v1/event-management/health',
      '/api/v1/ticketing/docs',
      '/api/v1/audience/unknown-route',
      '/api/v1/unknown/foo',
    ]) {
      const res = await sendRawRequest(gatewayBaseUrl, 'GET', p);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
    }

    const badMethod = await sendRawRequest(gatewayBaseUrl, 'DELETE', '/api/v1/identity/plans');
    expect(badMethod.status).toBe(404);
    expect(identity.recorded.length).toBe(0);
  });

  it('handles CORS preflight at Gateway and enforces allowed origins and headers', async () => {
    const okPreflight = await sendRawRequest(
      gatewayBaseUrl,
      'OPTIONS',
      '/api/v1/ticketing/orders/ord-1/pay',
      {
        headers: {
          Origin: 'https://frontend.example.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization,x-mock-payment-outcome',
        },
      },
    );

    expect(okPreflight.status).toBe(204);
    expect(okPreflight.headers['access-control-allow-origin']).toBe(
      'https://frontend.example.com',
    );
    expect(okPreflight.headers['access-control-allow-credentials']).toBe('true');
    expect(okPreflight.headers['access-control-allow-headers']).toContain('Authorization');
    expect(okPreflight.headers['access-control-allow-headers']).toContain(
      'x-mock-payment-outcome',
    );
    expect(okPreflight.headers['access-control-allow-headers']).not.toContain(
      'x-internal-service-key',
    );
    expect(okPreflight.headers['access-control-expose-headers']).toContain('x-request-id');
    expect(ticketing.recorded.length).toBe(0);

    const badPreflight = await sendRawRequest(
      gatewayBaseUrl,
      'OPTIONS',
      '/api/v1/identity/plans',
      {
        headers: {
          Origin: 'https://evil.example.com',
          'Access-Control-Request-Method': 'GET',
        },
      },
    );
    expect(badPreflight.headers['access-control-allow-origin']).toBeUndefined();
    expect(identity.recorded.length).toBe(0);
  });

  it('returns sanitized 504 on timeout without retrying POST/payment requests', async () => {
    const res = await sendRawRequest(
      gatewayBaseUrl,
      'POST',
      '/api/v1/ticketing/orders/slow-timeout/pay',
      {
        headers: {
          'content-type': 'application/json',
          Authorization: 'Bearer payer-token',
        },
        body: JSON.stringify({ method: 'MOCK' }),
      },
    );

    expect(res.status).toBe(504);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('UPSTREAM_TIMEOUT');
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
    expect(ticketing.recorded.length).toBe(1);
  });

  it('returns sanitized 502 on connection refused while /health stays 200', async () => {
    const deadUrl = await getClosedPortUrl();
    const prevUrl = process.env.API_GATEWAY_IDENTITY_URL;
    process.env.API_GATEWAY_IDENTITY_URL = deadUrl;
    const isolatedApp = await createGatewayApp();
    await isolatedApp.listen(0, '127.0.0.1');
    const addr = isolatedApp.getHttpServer().address() as AddressInfo;
    const isolatedBase = `http://127.0.0.1:${addr.port}`;

    try {
      const health = await sendRawRequest(isolatedBase, 'GET', '/health');
      expect(health.status).toBe(200);

      const res = await sendRawRequest(isolatedBase, 'GET', '/api/v1/identity/plans');
      expect(res.status).toBe(502);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain(deadUrl);
      expect(serialized).not.toContain('ECONNREFUSED');
      expect(serialized).not.toContain('stack');
    } finally {
      await isolatedApp.close();
      process.env.API_GATEWAY_IDENTITY_URL = prevUrl;
    }
  });

  it('exposes OpenAPI docs from ROUTE_REGISTRY without internal routes when SWAGGER_ENABLED=true', async () => {
    const res = await sendRawRequest(gatewayBaseUrl, 'GET', '/docs-json');
    expect(res.status).toBe(200);
    const paths = Object.keys(res.body.paths ?? {});
    expect(paths.some((p) => p.includes('/internal/'))).toBe(false);
    expect(paths).toContain('/api/v1/identity/auth/login');
    expect(paths).toContain('/api/v1/ticketing/orders/{orderId}/pay');
  });
});

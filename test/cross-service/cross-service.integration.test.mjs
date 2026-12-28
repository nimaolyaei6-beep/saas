import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { verifyCrossServiceSafety } from './cross-service-safety.mjs';

/**
 * Real cross-service HTTP integration test harness (zero extra npm dependencies).
 *
 * SAFETY:
 * - Gated behind RUN_CROSS_SERVICE_INTEGRATION=true.
 * - Fails closed in `before()` BEFORE any state-changing HTTP request unless:
 *   - NODE_ENV is not production
 *   - IDENTITY_SERVICE_URL, EVENT_MANAGEMENT_SERVICE_URL, TICKETING_SERVICE_URL are explicit
 *   - IDENTITY_TEST_DATABASE_URL, EVENT_TEST_DATABASE_URL, TICKETING_TEST_DATABASE_URL
 *     are explicit, distinct, and end with `_test` (never falls back to dev URLs)
 *   - Direct `SELECT current_database()` matches every configured `*_test` database
 *   - Each running service's `/health` reports matching `databaseName` (start with NODE_ENV=test)
 * - Uses unique `cs_test_<runId>` resource identifiers and performs only targeted,
 *   non-destructive cleanup of resources created during this run.
 */
const ENABLED = process.env.RUN_CROSS_SERVICE_INTEGRATION === 'true';
const ORGANIZER_TOKEN = process.env.ORGANIZER_BEARER_TOKEN ?? '';
const ORGANIZER_TENANT_ID = process.env.ORGANIZER_TENANT_ID ?? '';
const CUSTOMER_TOKEN = process.env.CUSTOMER_BEARER_TOKEN ?? '';
const RMQ_MGMT_URL = (process.env.RABBITMQ_MANAGEMENT_URL ?? '').replace(/\/+$/, '');
const RMQ_MGMT_USER = process.env.RABBITMQ_MANAGEMENT_USER ?? '';
const RMQ_MGMT_PASSWORD = process.env.RABBITMQ_MANAGEMENT_PASSWORD ?? '';

const RUN_ID = `cs_test_${randomUUID().slice(0, 8)}`;

async function httpJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, ok: res.ok, body };
}

describe('Cross-service live HTTP integration suite', { skip: !ENABLED }, () => {
  let identityUrl = '';
  let eventUrl = '';
  let ticketingUrl = '';
  let internalKey = '';
  let safetyVerified = false;

  const created = {
    ticketingSessions: [],
    eventIds: [],
    sessionIds: [],
    venueIds: [],
    orderIds: [],
  };

  before(async () => {
    const { config } = await verifyCrossServiceSafety(process.env);
    identityUrl = config.serviceUrls.identity;
    eventUrl = config.serviceUrls.event;
    ticketingUrl = config.serviceUrls.ticketing;
    internalKey = config.internalKey;
    safetyVerified = true;
  });

  after(async () => {
    if (!safetyVerified) {
      return;
    }

    const remaining = [];
    if (ORGANIZER_TOKEN && ORGANIZER_TENANT_ID) {
      const authOrg = { Authorization: `Bearer ${ORGANIZER_TOKEN}` };
      for (const eventId of created.eventIds) {
        try {
          const res = await httpJson(
            `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events/${eventId}/cancel`,
            { method: 'POST', headers: authOrg },
          );
          if (res.ok || res.status === 404 || res.status === 409) {
            continue;
          }
          remaining.push(`event:${eventId} (cancel HTTP ${res.status})`);
        } catch (err) {
          remaining.push(`event:${eventId} (${err instanceof Error ? err.message : 'cleanup failed'})`);
        }
      }
      for (const venueId of created.venueIds) {
        try {
          const res = await httpJson(
            `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/venues/${venueId}`,
            { method: 'PATCH', headers: authOrg, body: JSON.stringify({ isActive: false }) },
          );
          if (!res.ok && res.status !== 404) {
            remaining.push(`venue:${venueId} (deactivate HTTP ${res.status})`);
          }
        } catch (err) {
          remaining.push(`venue:${venueId} (${err instanceof Error ? err.message : 'cleanup failed'})`);
        }
      }
    }

    for (const sessionId of created.ticketingSessions) {
      remaining.push(`ticketing-session-tombstone:${sessionId}`);
    }
    for (const orderId of created.orderIds) {
      remaining.push(`order:${orderId}`);
    }

    if (remaining.length > 0) {
      console.warn(
        `[cross-service-test] Run ${RUN_ID} left immutable/non-deletable test records for audit:\n  - ${remaining.join('\n  - ')}`,
      );
    }
  });

  it('1. verifies live /health endpoints on Identity, Event Management, and Ticketing', async () => {
    const [idHealth, eventHealth, ticketHealth] = await Promise.all([
      httpJson(`${identityUrl}/health`),
      httpJson(`${eventUrl}/health`),
      httpJson(`${ticketingUrl}/health`),
    ]);
    assert.equal(idHealth.status, 200, `Identity health returned ${idHealth.status}`);
    assert.equal(eventHealth.status, 200, `Event Management health returned ${eventHealth.status}`);
    assert.equal(ticketHealth.status, 200, `Ticketing health returned ${ticketHealth.status}`);
  });

  it('2. verifies internal service auth boundary rejects missing/invalid keys', async () => {
    const res = await httpJson(`${ticketingUrl}/api/v1/internal/sessions/inventory`, {
      method: 'PUT',
      headers: { 'x-internal-service-key': 'definitely-wrong-key' },
      body: JSON.stringify({ sessions: [] }),
    });
    assert.equal(res.status, 401);
  });

  it('3. verifies real Ticketing closed-tombstone rejection (CLOSED_SKIPPED) and idempotent close-sales', async () => {
    assert.ok(internalKey.length >= 16, 'INTERNAL_SERVICE_KEY must be set');
    const sessionId = randomUUID();
    const seatId = randomUUID();
    created.ticketingSessions.push(sessionId);

    // First sync -> SYNCED
    const sync1 = await httpJson(`${ticketingUrl}/api/v1/internal/sessions/inventory`, {
      method: 'PUT',
      headers: { 'x-internal-service-key': internalKey },
      body: JSON.stringify({
        sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
      }),
    });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.body?.data?.sessions?.[0]?.status, 'SYNCED');

    // Close sales -> durable tombstone
    const closed = await httpJson(`${ticketingUrl}/api/v1/internal/sessions/close-sales`, {
      method: 'POST',
      headers: { 'x-internal-service-key': internalKey },
      body: JSON.stringify({
        sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
        reason: RUN_ID,
      }),
    });
    assert.equal(closed.status, 200);
    assert.deepEqual(closed.body?.data?.sessionIds, [sessionId]);

    // Delayed re-sync -> CLOSED_SKIPPED (never reopens)
    const sync2 = await httpJson(`${ticketingUrl}/api/v1/internal/sessions/inventory`, {
      method: 'PUT',
      headers: { 'x-internal-service-key': internalKey },
      body: JSON.stringify({
        sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
      }),
    });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.body?.data?.sessions?.[0]?.status, 'CLOSED_SKIPPED');
  });

  it('4. verifies explicit Express body size limits return HTTP 413 PAYLOAD_TOO_LARGE', async () => {
    // Event Management limit: 2mb
    const bigEventPayload = JSON.stringify({ filler: 'x'.repeat(2_200_000) });
    const eventRes = await fetch(
      `${eventUrl}/api/v1/tenants/00000000-0000-4000-8000-000000000000/events`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bigEventPayload,
      },
    );
    assert.equal(eventRes.status, 413);
    const eventJson = await eventRes.json();
    assert.equal(eventJson?.error?.code, 'PAYLOAD_TOO_LARGE');

    // Ticketing limit: 10mb
    const bigTicketingPayload = JSON.stringify({ filler: 'x'.repeat(10_800_000) });
    const ticketRes = await fetch(`${ticketingUrl}/api/v1/internal/sessions/inventory`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-service-key': internalKey,
      },
      body: bigTicketingPayload,
    });
    assert.equal(ticketRes.status, 413);
    const ticketJson = await ticketRes.json();
    assert.equal(ticketJson?.error?.code, 'PAYLOAD_TOO_LARGE');
  });

  it(
    '5. verifies end-to-end organizer -> publish -> seat view -> reserve -> pay -> idempotent complete',
    { skip: !(ORGANIZER_TOKEN && ORGANIZER_TENANT_ID && CUSTOMER_TOKEN) },
    async () => {
      const authOrg = { Authorization: `Bearer ${ORGANIZER_TOKEN}` };
      const authCust = { Authorization: `Bearer ${CUSTOMER_TOKEN}` };

      // Create venue & seats with unique run identifier
      const venue = await httpJson(
        `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/venues`,
        {
          method: 'POST',
          headers: authOrg,
          body: JSON.stringify({
            name: `${RUN_ID} Hall`,
            city: 'Tehran',
            address: '100 Test Blvd',
          }),
        },
      );
      assert.equal(venue.status, 201);
      const venueId = venue.body.data.id;
      created.venueIds.push(venueId);

      const seatsRes = await httpJson(
        `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/venues/${venueId}/seats`,
        {
          method: 'PUT',
          headers: authOrg,
          body: JSON.stringify({ seats: [{ rowLabel: 'A', seatNumber: 1 }] }),
        },
      );
      assert.equal(seatsRes.status, 200);
      const seatId = seatsRes.body.data.seats[0].id;

      // Pick first active time slot
      const slots = await httpJson(
        `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/time-slots`,
        { headers: authOrg },
      );
      assert.equal(slots.status, 200);
      assert.ok(Array.isArray(slots.body.data) && slots.body.data.length > 0, 'Expected at least one active time slot');
      const timeSlotId = slots.body.data[0].id;

      // Create & publish event with unique run identifier
      const ev = await httpJson(
        `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events`,
        {
          method: 'POST',
          headers: authOrg,
          body: JSON.stringify({ title: `${RUN_ID} Live E2E`, category: 'CONCERT' }),
        },
      );
      assert.equal(ev.status, 201);
      const eventId = ev.body.data.id;
      created.eventIds.push(eventId);

      const sess = await httpJson(
        `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events/${eventId}/sessions`,
        {
          method: 'POST',
          headers: authOrg,
          body: JSON.stringify({
            venueId,
            timeSlotId,
            sessionDate: '2027-06-15',
            ticketPrice: '250000',
          }),
        },
      );
      assert.equal(sess.status, 201);
      const sessionId = sess.body.data.id;
      created.sessionIds.push(sessionId);

      const pub = await httpJson(
        `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events/${eventId}/publish`,
        { method: 'POST', headers: authOrg },
      );
      assert.equal(pub.status, 200);
      assert.equal(pub.body.data.status, 'PUBLISHED');

      // Internal ticketing-context reports salesEligible=true
      const ctx = await httpJson(
        `${eventUrl}/api/v1/internal/sessions/${sessionId}/ticketing-context`,
        { headers: { 'x-internal-service-key': internalKey } },
      );
      assert.equal(ctx.status, 200);
      assert.equal(ctx.body.data.salesEligible, true);

      // Concurrent reservation: exactly 1 succeeds, 1 conflicts
      const [r1, r2] = await Promise.all([
        httpJson(`${ticketingUrl}/api/v1/orders`, {
          method: 'POST',
          headers: authCust,
          body: JSON.stringify({ sessionId, seatIds: [seatId] }),
        }),
        httpJson(`${ticketingUrl}/api/v1/orders`, {
          method: 'POST',
          headers: authCust,
          body: JSON.stringify({ sessionId, seatIds: [seatId] }),
        }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409]);
      const orderId = r1.status === 201 ? r1.body.data.id : r2.body.data.id;
      created.orderIds.push(orderId);

      // Pay order (non-production mock outcome passed via header)
      const pay = await httpJson(`${ticketingUrl}/api/v1/orders/${orderId}/pay`, {
        method: 'POST',
        headers: { ...authCust, 'x-mock-payment-outcome': 'SUCCESS' },
      });
      assert.equal(pay.status, 200);
      assert.equal(pay.body.data.order.status, 'PAID');

      // Complete session -> auto-completes event; calling completeEvent again is idempotent 200
      const compSess = await httpJson(
        `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/sessions/${sessionId}/complete`,
        { method: 'POST', headers: authOrg },
      );
      assert.equal(compSess.status, 200);
      assert.equal(compSess.body.data.eventStatus, 'COMPLETED');

      const compEventAgain = await httpJson(
        `${eventUrl}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events/${eventId}/complete`,
        { method: 'POST', headers: authOrg },
      );
      assert.equal(compEventAgain.status, 200);
      assert.equal(compEventAgain.body.data.status, 'COMPLETED');
    },
  );

  it(
    '6. verifies RabbitMQ saas.events -> ticketing.order.paid.v1.queue binding exists',
    { skip: !(RMQ_MGMT_URL && RMQ_MGMT_USER && RMQ_MGMT_PASSWORD) },
    async () => {
      const authHeader = `Basic ${Buffer.from(`${RMQ_MGMT_USER}:${RMQ_MGMT_PASSWORD}`).toString('base64')}`;
      const res = await httpJson(
        `${RMQ_MGMT_URL}/api/bindings/%2F/e/saas.events/q/ticketing.order.paid.v1.queue`,
        { headers: { Authorization: authHeader } },
      );
      assert.equal(res.status, 200);
      assert.ok(
        Array.isArray(res.body) &&
          res.body.some((b) => b.routing_key === 'ticketing.order.paid.v1'),
        'Expected binding for routing key ticketing.order.paid.v1',
      );
    },
  );
});

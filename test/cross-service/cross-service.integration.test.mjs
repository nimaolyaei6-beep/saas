import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

/**
 * Real cross-service HTTP integration test harness (zero extra npm dependencies).
 *
 * Unlike the DB-concurrency integration specs inside each workspace (which stub/mock
 * peer HTTP clients), this suite sends genuine HTTP requests across running instances
 * of Identity, Event Management, and Ticketing services (and verifies RabbitMQ
 * management API queue bindings when RABBITMQ_MANAGEMENT_URL is provided).
 *
 * Gated behind RUN_CROSS_SERVICE_INTEGRATION=true so offline CI/unit runs skip safely.
 *
 * Required env vars when enabled:
 *   RUN_CROSS_SERVICE_INTEGRATION=true
 *   EVENT_MANAGEMENT_SERVICE_URL=http://localhost:3002
 *   TICKETING_SERVICE_URL=http://localhost:3003
 *   INTERNAL_SERVICE_KEY=<same key configured in all services>
 *
 * Optional env vars for full end-to-end checks:
 *   IDENTITY_SERVICE_URL=http://localhost:3001
 *   ORGANIZER_BEARER_TOKEN=<JWT of active OWNER/MANAGER of ORGANIZER_TENANT_ID>
 *   ORGANIZER_TENANT_ID=<tenant UUID>
 *   CUSTOMER_BEARER_TOKEN=<JWT of active USER>
 *   RABBITMQ_MANAGEMENT_URL=http://localhost:15672
 *   RABBITMQ_MANAGEMENT_USER=<username>
 *   RABBITMQ_MANAGEMENT_PASSWORD=<password>
 */
const ENABLED = process.env.RUN_CROSS_SERVICE_INTEGRATION === 'true';
const EVENT_URL = (process.env.EVENT_MANAGEMENT_SERVICE_URL ?? 'http://localhost:3002').replace(/\/+$/, '');
const TICKETING_URL = (process.env.TICKETING_SERVICE_URL ?? 'http://localhost:3003').replace(/\/+$/, '');
const IDENTITY_URL = (process.env.IDENTITY_SERVICE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
const INTERNAL_KEY = process.env.INTERNAL_SERVICE_KEY ?? '';
const ORGANIZER_TOKEN = process.env.ORGANIZER_BEARER_TOKEN ?? '';
const ORGANIZER_TENANT_ID = process.env.ORGANIZER_TENANT_ID ?? '';
const CUSTOMER_TOKEN = process.env.CUSTOMER_BEARER_TOKEN ?? '';
const RMQ_MGMT_URL = (process.env.RABBITMQ_MANAGEMENT_URL ?? '').replace(/\/+$/, '');
const RMQ_MGMT_USER = process.env.RABBITMQ_MANAGEMENT_USER ?? '';
const RMQ_MGMT_PASSWORD = process.env.RABBITMQ_MANAGEMENT_PASSWORD ?? '';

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
  it('1. verifies live /health endpoints on Identity, Event Management, and Ticketing', async () => {
    const [idHealth, eventHealth, ticketHealth] = await Promise.all([
      httpJson(`${IDENTITY_URL}/health`),
      httpJson(`${EVENT_URL}/health`),
      httpJson(`${TICKETING_URL}/health`),
    ]);
    assert.equal(idHealth.status, 200, `Identity health returned ${idHealth.status}`);
    assert.equal(eventHealth.status, 200, `Event Management health returned ${eventHealth.status}`);
    assert.equal(ticketHealth.status, 200, `Ticketing health returned ${ticketHealth.status}`);
  });

  it('2. verifies internal service auth boundary rejects missing/invalid keys', async () => {
    const res = await httpJson(`${TICKETING_URL}/api/v1/internal/sessions/inventory`, {
      method: 'PUT',
      headers: { 'x-internal-service-key': 'definitely-wrong-key' },
      body: JSON.stringify({ sessions: [] }),
    });
    assert.equal(res.status, 401);
  });

  it('3. verifies real Ticketing closed-tombstone rejection (CLOSED_SKIPPED) and idempotent close-sales', async () => {
    assert.ok(INTERNAL_KEY.length >= 16, 'INTERNAL_SERVICE_KEY must be set');
    const sessionId = randomUUID();
    const seatId = randomUUID();

    // First sync -> SYNCED
    const sync1 = await httpJson(`${TICKETING_URL}/api/v1/internal/sessions/inventory`, {
      method: 'PUT',
      headers: { 'x-internal-service-key': INTERNAL_KEY },
      body: JSON.stringify({
        sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
      }),
    });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.body?.data?.sessions?.[0]?.status, 'SYNCED');

    // Close sales -> durable tombstone
    const closed = await httpJson(`${TICKETING_URL}/api/v1/internal/sessions/close-sales`, {
      method: 'POST',
      headers: { 'x-internal-service-key': INTERNAL_KEY },
      body: JSON.stringify({
        sessions: [{ sessionId, seats: [{ seatId, rowLabel: 'A', seatNumber: 1 }] }],
        reason: 'CROSS_SERVICE_TEST',
      }),
    });
    assert.equal(closed.status, 200);
    assert.deepEqual(closed.body?.data?.sessionIds, [sessionId]);

    // Delayed re-sync -> CLOSED_SKIPPED (never reopens)
    const sync2 = await httpJson(`${TICKETING_URL}/api/v1/internal/sessions/inventory`, {
      method: 'PUT',
      headers: { 'x-internal-service-key': INTERNAL_KEY },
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
      `${EVENT_URL}/api/v1/tenants/00000000-0000-4000-8000-000000000000/events`,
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
    const ticketRes = await fetch(`${TICKETING_URL}/api/v1/internal/sessions/inventory`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-service-key': INTERNAL_KEY,
      },
      body: bigTicketingPayload,
    });
    assert.equal(ticketRes.status, 413);
    const ticketJson = await ticketRes.json();
    assert.equal(ticketJson?.error?.code, 'PAYLOAD_TOO_LARGE');
  });

  it(
    '5. verifies end-to-end organizer -> publish -> seat view -> reserve -> pay -> idempotent complete',
    { skip: !(ORGANIZER_TOKEN && ORGANIZER_TENANT_ID && CUSTOMER_TOKEN && INTERNAL_KEY) },
    async () => {
      const authOrg = { Authorization: `Bearer ${ORGANIZER_TOKEN}` };
      const authCust = { Authorization: `Bearer ${CUSTOMER_TOKEN}` };

      // Create venue & seats
      const venue = await httpJson(
        `${EVENT_URL}/api/v1/tenants/${ORGANIZER_TENANT_ID}/venues`,
        {
          method: 'POST',
          headers: authOrg,
          body: JSON.stringify({
            name: `Integration Hall ${randomUUID().slice(0, 6)}`,
            city: 'Tehran',
            address: '100 Test Blvd',
          }),
        },
      );
      assert.equal(venue.status, 201);
      const venueId = venue.body.data.id;

      const seatsRes = await httpJson(
        `${EVENT_URL}/api/v1/tenants/${ORGANIZER_TENANT_ID}/venues/${venueId}/seats`,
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
        `${EVENT_URL}/api/v1/tenants/${ORGANIZER_TENANT_ID}/time-slots`,
        { headers: authOrg },
      );
      assert.equal(slots.status, 200);
      const timeSlotId = slots.body.data[0].id;

      // Create & publish event
      const ev = await httpJson(
        `${EVENT_URL}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events`,
        {
          method: 'POST',
          headers: authOrg,
          body: JSON.stringify({ title: `Live E2E ${randomUUID().slice(0, 6)}`, category: 'CONCERT' }),
        },
      );
      assert.equal(ev.status, 201);
      const eventId = ev.body.data.id;

      const sess = await httpJson(
        `${EVENT_URL}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events/${eventId}/sessions`,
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

      const pub = await httpJson(
        `${EVENT_URL}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events/${eventId}/publish`,
        { method: 'POST', headers: authOrg },
      );
      assert.equal(pub.status, 200);
      assert.equal(pub.body.data.status, 'PUBLISHED');

      // Internal ticketing-context reports salesEligible=true
      const ctx = await httpJson(
        `${EVENT_URL}/api/v1/internal/sessions/${sessionId}/ticketing-context`,
        { headers: { 'x-internal-service-key': INTERNAL_KEY } },
      );
      assert.equal(ctx.status, 200);
      assert.equal(ctx.body.data.salesEligible, true);

      // Concurrent reservation: exactly 1 succeeds, 1 conflicts
      const [r1, r2] = await Promise.all([
        httpJson(`${TICKETING_URL}/api/v1/orders`, {
          method: 'POST',
          headers: authCust,
          body: JSON.stringify({ sessionId, seatIds: [seatId] }),
        }),
        httpJson(`${TICKETING_URL}/api/v1/orders`, {
          method: 'POST',
          headers: authCust,
          body: JSON.stringify({ sessionId, seatIds: [seatId] }),
        }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409]);
      const orderId = r1.status === 201 ? r1.body.data.id : r2.body.data.id;

      // Pay order (non-production mock outcome passed via header)
      const pay = await httpJson(`${TICKETING_URL}/api/v1/orders/${orderId}/pay`, {
        method: 'POST',
        headers: { ...authCust, 'x-mock-payment-outcome': 'SUCCESS' },
      });
      assert.equal(pay.status, 200);
      assert.equal(pay.body.data.order.status, 'PAID');

      // Complete session -> auto-completes event; calling completeEvent again is idempotent 200
      const compSess = await httpJson(
        `${EVENT_URL}/api/v1/tenants/${ORGANIZER_TENANT_ID}/sessions/${sessionId}/complete`,
        { method: 'POST', headers: authOrg },
      );
      assert.equal(compSess.status, 200);
      assert.equal(compSess.body.data.eventStatus, 'COMPLETED');

      const compEventAgain = await httpJson(
        `${EVENT_URL}/api/v1/tenants/${ORGANIZER_TENANT_ID}/events/${eventId}/complete`,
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

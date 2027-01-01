import { randomUUID } from 'node:crypto';
import type { VerifiedTenantContext } from '../../src/auth/jwt.types.js';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import { isExclusionConstraintError } from '../../src/common/utils/prisma-error.util.js';
import { timeStringToPrismaDate } from '../../src/common/utils/time-format.util.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { EventsService } from '../../src/events/events.service.js';
import type { PosterStorageService } from '../../src/events/poster-storage.service.js';
import { SessionsService } from '../../src/sessions/sessions.service.js';
import type { TicketingClientService } from '../../src/ticketing-client/ticketing-client.service.js';
import { TimeSlotsService } from '../../src/time-slots/time-slots.service.js';
import { VenuesService } from '../../src/venues/venues.service.js';
import {
  createEventTestPrismaClient,
  resetEventDatabase,
} from '../helpers/test-db.js';

/**
 * PostgreSQL concurrency & constraint integration tests (with stubbed peer Ticketing client).
 *
 * NOTE (Test classification): This suite exercises real PostgreSQL locking, exclusion
 * constraints, advisory locks, and migrations for Event Management. It stubs out
 * TicketingClientService and therefore does NOT perform real HTTP cross-service
 * integration testing. For live HTTP multi-service verification, run:
 *
 *   npm run test:integration:cross-service
 *
 * Requires an isolated empty test database whose name ends with "_test"
 * (for example: event_db_test) with migrations already applied:
 *
 *   EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public" \
 *   npm run prisma:migrate:deploy:event
 *
 *   EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public" \
 *   npm run test:integration:event
 */
describe('Event Management PostgreSQL concurrency & constraints (DB integration, stubbed Ticketing)', () => {
  const { prisma, pool } = createEventTestPrismaClient();
  const prismaService = prisma as unknown as PrismaService;
  const ticketingClient = {
    syncSessionInventory: async (sessions: Array<{ sessionId: string }>) => ({
      sessions: sessions.map((s) => ({
        sessionId: s.sessionId,
        status: 'SYNCED' as const,
        inserted: 1,
        updated: 0,
        deleted: 0,
        preserved: 0,
      })),
      batchCount: 1,
    }),
    assertAllSessionsSynced: () => undefined,
    closeSessionSales: async (sessions: Array<{ sessionId: string }>) => ({
      sessionIds: sessions.map((s) => s.sessionId),
      closedSeatRows: sessions.length,
      tombstonesInserted: 0,
      expiredOrders: 0,
      releasedSeats: 0,
      failedPendingPayments: 0,
      batchCount: 1,
    }),
    inspectSessionInventory: async (sessionId: string) => ({
      sessionId,
      totalSeats: 1,
      soldSeats: 0,
      activeReservedSeats: 0,
      availableSeats: 1,
    }),
    inspectSessionsInventoryBatch: async (sessionIds: readonly string[]) => ({
      sessions: sessionIds.map((sessionId) => ({
        sessionId,
        totalSeats: 1,
        soldSeats: 0,
        activeReservedSeats: 0,
        availableSeats: 1,
      })),
    }),
    retireSessionInventory: async () => undefined,
    acquireSessionUpdateGate: async (
      sessionId: string,
      payload: {
        operationId: string;
        fencingToken: number;
        expectedRevision: number;
      },
    ) => ({
      sessionId,
      operationId: payload.operationId,
      fencingToken: payload.fencingToken,
      acceptedRevision: payload.expectedRevision,
      acquired: true,
      alreadyHeld: false,
    }),
    syncSessionAcceptedRevision: async (
      sessionId: string,
      payload: {
        operationId: string;
        fencingToken: number;
        newRevision: number;
      },
    ) => ({
      sessionId,
      operationId: payload.operationId,
      fencingToken: payload.fencingToken,
      acceptedRevision: payload.newRevision,
      alreadySynced: false,
    }),
    releaseSessionUpdateGate: async (
      sessionId: string,
      payload: {
        operationId: string;
        fencingToken: number;
        expectedRevision: number;
      },
    ) => ({
      sessionId,
      operationId: payload.operationId,
      fencingToken: payload.fencingToken,
      acceptedRevision: payload.expectedRevision,
      released: true,
      alreadyReleased: false,
    }),
  } as unknown as TicketingClientService;
  const posterStorage = {
    savePoster: async () => ({
      posterKey: '00000000-0000-4000-8000-000000000001.png',
      contentType: 'image/png',
      posterUrl: '/api/v1/event-management/public/events/posters/00000000-0000-4000-8000-000000000001.png',
    }),
    readPoster: async () => ({ buffer: Buffer.alloc(0), contentType: 'image/png' }),
    deletePoster: async () => undefined,
    buildPublicPosterUrl: (key: string | null | undefined) =>
      key ? `/api/v1/event-management/public/events/posters/${key}` : null,
  } as unknown as PosterStorageService;
  const eventsService = new EventsService(prismaService, ticketingClient, posterStorage);
  const sessionsService = new SessionsService(prismaService, ticketingClient);
  const venuesService = new VenuesService(prismaService);
  const timeSlotsService = new TimeSlotsService(prismaService);

  const tenantContext = (tenantId: string, maxActiveEvents: number): VerifiedTenantContext => ({
    tenantId,
    tenantStatus: 'ACTIVE',
    isMember: true,
    memberRole: 'OWNER',
    subscriptionStatus: 'ACTIVE',
    startsAt: null,
    endsAt: null,
    planId: randomUUID(),
    planName: 'Test Plan',
    maxActiveEvents,
    maxCampaignsPerMonth: 100,
  });

  beforeEach(async () => {
    await resetEventDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool.end();
  });

  async function seedVenueWithSeat(tenantId: string) {
    const venue = await venuesService.createTenantVenue(tenantId, {
      name: `Hall ${randomUUID().slice(0, 6)}`,
      city: 'Tehran',
      address: 'Test St 1',
    });
    return venuesService.replaceTenantVenueSeats(tenantId, venue.id, [
      { rowLabel: 'A', seatNumber: 1 },
    ]);
  }

  async function seedTimeSlot(startsAt = '14:00', endsAt = '16:00') {
    return timeSlotsService.createTimeSlot({ startsAt, endsAt, isActive: true });
  }

  it('enforces active-event quota under concurrent publishEvent calls for different events of one tenant', async () => {
    const tenantId = randomUUID();
    const venueA = await seedVenueWithSeat(tenantId);
    const venueB = await seedVenueWithSeat(tenantId);
    const slot = await seedTimeSlot('14:00', '16:00');

    const eventA = await eventsService.createEvent(tenantId, { title: 'Event A', category: 'CONCERT' });
    const eventB = await eventsService.createEvent(tenantId, { title: 'Event B', category: 'CONCERT' });

    await sessionsService.createSession(tenantId, eventA.id, {
      venueId: venueA.id,
      timeSlotId: slot.id,
      sessionDate: '2026-12-30',
      ticketPrice: '10000',
    });
    await sessionsService.createSession(tenantId, eventB.id, {
      venueId: venueB.id,
      timeSlotId: slot.id,
      sessionDate: '2026-12-30',
      ticketPrice: '10000',
    });

    const ctx = tenantContext(tenantId, 1);
    const results = await Promise.allSettled([
      eventsService.publishEvent(tenantId, eventA.id, ctx),
      eventsService.publishEvent(tenantId, eventB.id, ctx),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = (rejected[0] as PromiseRejectedResult).reason;
    expect(reason).toBeInstanceOf(AppException);
    expect((reason as AppException).code).toBe(ERROR_CODES.ACTIVE_EVENT_LIMIT_REACHED);

    const publishedCount = await prisma.event.count({
      where: { tenantId, status: 'PUBLISHED' },
    });
    expect(publishedCount).toBe(1);
  });

  it('serializes concurrent session creation and event publication cleanly', async () => {
    const tenantId = randomUUID();
    const venue = await seedVenueWithSeat(tenantId);
    const slot1 = await seedTimeSlot('14:00', '16:00');
    const slot2 = await seedTimeSlot('16:00', '18:00');
    const event = await eventsService.createEvent(tenantId, { title: 'Combo', category: 'THEATER' });

    await sessionsService.createSession(tenantId, event.id, {
      venueId: venue.id,
      timeSlotId: slot1.id,
      sessionDate: '2026-12-30',
      ticketPrice: '20000',
    });

    const results = await Promise.allSettled([
      eventsService.publishEvent(tenantId, event.id, tenantContext(tenantId, 5)),
      sessionsService.createSession(tenantId, event.id, {
        venueId: venue.id,
        timeSlotId: slot2.id,
        sessionDate: '2026-12-30',
        ticketPrice: '25000',
      }),
    ]);

    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const persisted = await prisma.session.count({ where: { eventId: event.id } });
    expect(persisted).toBe(2);
  });

  it('serializes concurrent session transitions and preserves aggregate Event status', async () => {
    const tenantId = randomUUID();
    const venue = await seedVenueWithSeat(tenantId);
    const slot1 = await seedTimeSlot('14:00', '16:00');
    const slot2 = await seedTimeSlot('16:00', '18:00');
    const event = await eventsService.createEvent(tenantId, { title: 'Dual', category: 'CONCERT' });

    const s1 = await sessionsService.createSession(tenantId, event.id, {
      venueId: venue.id,
      timeSlotId: slot1.id,
      sessionDate: '2026-12-30',
      ticketPrice: '1000',
    });
    const s2 = await sessionsService.createSession(tenantId, event.id, {
      venueId: venue.id,
      timeSlotId: slot2.id,
      sessionDate: '2026-12-30',
      ticketPrice: '1000',
    });
    await eventsService.publishEvent(tenantId, event.id, tenantContext(tenantId, 5));

    const results = await Promise.all([
      sessionsService.completeSession(tenantId, s1.id),
      sessionsService.cancelSession(tenantId, s2.id),
    ]);
    expect(results).toHaveLength(2);

    const finalEvent = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    const finalS1 = await prisma.session.findUniqueOrThrow({ where: { id: s1.id } });
    const finalS2 = await prisma.session.findUniqueOrThrow({ where: { id: s2.id } });
    expect(finalS1.status).toBe('COMPLETED');
    expect(finalS2.status).toBe('CANCELLED');
    expect(finalEvent.status).toBe('COMPLETED');
  });

  it('keeps Event COMPLETED when cancelEvent runs after a session is already COMPLETED (sequential)', async () => {
    const tenantId = randomUUID();
    const venue = await seedVenueWithSeat(tenantId);
    const slot1 = await seedTimeSlot('14:00', '16:00');
    const slot2 = await seedTimeSlot('16:00', '18:00');
    const event = await eventsService.createEvent(tenantId, { title: 'CancelAfterComplete', category: 'CONCERT' });

    const s1 = await sessionsService.createSession(tenantId, event.id, {
      venueId: venue.id,
      timeSlotId: slot1.id,
      sessionDate: '2026-12-30',
      ticketPrice: '1000',
    });
    const s2 = await sessionsService.createSession(tenantId, event.id, {
      venueId: venue.id,
      timeSlotId: slot2.id,
      sessionDate: '2026-12-30',
      ticketPrice: '1000',
    });
    await eventsService.publishEvent(tenantId, event.id, tenantContext(tenantId, 5));
    await sessionsService.completeSession(tenantId, s1.id);

    const updated = await eventsService.cancelEvent(tenantId, event.id);
    expect(updated.status).toBe('COMPLETED');

    const [finalS1, finalS2] = await Promise.all([
      prisma.session.findUniqueOrThrow({ where: { id: s1.id } }),
      prisma.session.findUniqueOrThrow({ where: { id: s2.id } }),
    ]);
    expect(finalS1.status).toBe('COMPLETED');
    expect(finalS2.status).toBe('CANCELLED');
  });

  it('serializes genuine concurrent completeSession and cancelEvent on the same Event row lock', async () => {
    const tenantId = randomUUID();
    const venue = await seedVenueWithSeat(tenantId);
    const slot1 = await seedTimeSlot('14:00', '16:00');
    const slot2 = await seedTimeSlot('16:00', '18:00');
    const event = await eventsService.createEvent(tenantId, { title: 'CancelRace', category: 'CONCERT' });

    const s1 = await sessionsService.createSession(tenantId, event.id, {
      venueId: venue.id,
      timeSlotId: slot1.id,
      sessionDate: '2026-12-30',
      ticketPrice: '1000',
    });
    const s2 = await sessionsService.createSession(tenantId, event.id, {
      venueId: venue.id,
      timeSlotId: slot2.id,
      sessionDate: '2026-12-30',
      ticketPrice: '1000',
    });
    await eventsService.publishEvent(tenantId, event.id, tenantContext(tenantId, 5));

    // Hold a real FOR UPDATE lock on the Event row so both concurrent transactions
    // genuinely arrive at PostgreSQL lock contention before being released together.
    const barrierClient = await pool.connect();
    let barrierOpen = false;
    let completeResult: PromiseSettledResult<Awaited<ReturnType<typeof sessionsService.completeSession>>>;
    let cancelResult: PromiseSettledResult<Awaited<ReturnType<typeof eventsService.cancelEvent>>>;

    try {
      await barrierClient.query('BEGIN');
      barrierOpen = true;
      const pidResult = await barrierClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const barrierPid = pidResult.rows[0].pid;
      await barrierClient.query('SELECT id FROM events WHERE id = $1::uuid FOR UPDATE', [event.id]);

      const racePromise = Promise.allSettled([
        sessionsService.completeSession(tenantId, s1.id),
        eventsService.cancelEvent(tenantId, event.id),
      ]);

      const deadline = Date.now() + 5000;
      let waitingCount = 0;
      while (Date.now() < deadline) {
        const res = await pool.query<{ waiting: number }>(
          `SELECT COUNT(*)::int AS waiting
           FROM pg_stat_activity
           WHERE datname = current_database()
             AND pid <> $1
             AND state = 'active'
             AND wait_event_type = 'Lock'
             AND query ILIKE '%FROM events%FOR UPDATE%'`,
          [barrierPid],
        );
        waitingCount = res.rows[0]?.waiting ?? 0;
        if (waitingCount >= 2) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      if (waitingCount < 2) {
        throw new Error(
          `Expected both concurrent transactions to wait on the Event row lock, saw ${waitingCount}`,
        );
      }

      await barrierClient.query('ROLLBACK');
      barrierOpen = false;

      [completeResult, cancelResult] = await racePromise;
    } finally {
      if (barrierOpen) {
        await barrierClient.query('ROLLBACK').catch(() => undefined);
      }
      barrierClient.release();
    }

    // Independently inspect final committed database state after both operations settle.
    const [finalEvent, finalS1, finalS2] = await Promise.all([
      prisma.event.findUniqueOrThrow({ where: { id: event.id } }),
      prisma.session.findUniqueOrThrow({ where: { id: s1.id } }),
      prisma.session.findUniqueOrThrow({ where: { id: s2.id } }),
    ]);

    expect(cancelResult.status).toBe('fulfilled');
    if (cancelResult.status !== 'fulfilled') {
      throw cancelResult.reason;
    }

    if (completeResult.status === 'fulfilled') {
      // Outcome A: completeSession acquired the Event lock first.
      expect(cancelResult.value.status).toBe('COMPLETED');
      expect(finalEvent.status).toBe('COMPLETED');
      expect(finalS1.status).toBe('COMPLETED');
      expect(finalS2.status).toBe('CANCELLED');
    } else {
      // Outcome B: cancelEvent acquired the Event lock first.
      expect(completeResult.reason).toBeInstanceOf(AppException);
      expect((completeResult.reason as AppException).code).toBe(
        ERROR_CODES.INVALID_SESSION_STATE_TRANSITION,
      );
      expect(cancelResult.value.status).toBe('CANCELLED');
      expect(finalEvent.status).toBe('CANCELLED');
      expect(finalS1.status).toBe('CANCELLED');
      expect(finalS2.status).toBe('CANCELLED');
    }
  });

  it('serializes concurrent TimeSlot deactivation and Session creation on the same TimeSlot row', async () => {
    const tenantId = randomUUID();
    const venue = await seedVenueWithSeat(tenantId);
    const slot = await seedTimeSlot('14:00', '16:00');
    const event = await eventsService.createEvent(tenantId, { title: 'SlotRace', category: 'CONCERT' });

    const [deactivateResult, createResult] = await Promise.allSettled([
      timeSlotsService.deactivateTimeSlot(slot.id),
      sessionsService.createSession(tenantId, event.id, {
        venueId: venue.id,
        timeSlotId: slot.id,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ]);

    expect(deactivateResult.status).toBe('fulfilled');
    if (createResult.status === 'rejected') {
      expect(createResult.reason).toBeInstanceOf(AppException);
      expect((createResult.reason as AppException).code).toBe(ERROR_CODES.TIME_SLOT_INACTIVE);
    }
  });

  it('serializes concurrent Venue seat-layout replacement and Session creation on the same Venue row', async () => {
    const tenantId = randomUUID();
    const venue = await seedVenueWithSeat(tenantId);
    const slot = await seedTimeSlot('14:00', '16:00');
    const event = await eventsService.createEvent(tenantId, { title: 'VenueRace', category: 'CONCERT' });

    const [layoutResult, sessionResult] = await Promise.allSettled([
      venuesService.replaceTenantVenueSeats(tenantId, venue.id, []),
      sessionsService.createSession(tenantId, event.id, {
        venueId: venue.id,
        timeSlotId: slot.id,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ]);

    // Exactly one wins the conflicting invariant: either layout emptied first (session rejected VENUE_NO_SEATS)
    // or session created first (layout rejected VENUE_IN_USE).
    const fulfilledCount = [layoutResult, sessionResult].filter((r) => r.status === 'fulfilled').length;
    expect(fulfilledCount).toBe(1);
    if (sessionResult.status === 'rejected') {
      expect((sessionResult.reason as AppException).code).toBe(ERROR_CODES.VENUE_NO_SEATS);
    }
    if (layoutResult.status === 'rejected') {
      expect((layoutResult.reason as AppException).code).toBe(ERROR_CODES.VENUE_IN_USE);
    }
  });

  it('enforces PostgreSQL GiST exclusion constraint against overlapping active TimeSlots', async () => {
    await seedTimeSlot('14:00', '16:00');
    let caught: unknown;
    try {
      await prisma.timeSlot.create({
        data: {
          startsAt: timeStringToPrismaDate('15:00'),
          endsAt: timeStringToPrismaDate('17:00'),
          isActive: true,
        },
      });
    } catch (err) {
      caught = err;
    }
    expect(isExclusionConstraintError(caught, 'time_slots_no_active_overlap_excl')).toBe(true);
  });

  it('enforces unique Session constraints for (event, date, slot) and (venue, date, slot)', async () => {
    const tenantId = randomUUID();
    const venueA = await seedVenueWithSeat(tenantId);
    const venueB = await seedVenueWithSeat(tenantId);
    const slot = await seedTimeSlot('14:00', '16:00');
    const eventA = await eventsService.createEvent(tenantId, { title: 'A', category: 'CONCERT' });
    const eventB = await eventsService.createEvent(tenantId, { title: 'B', category: 'CONCERT' });

    await sessionsService.createSession(tenantId, eventA.id, {
      venueId: venueA.id,
      timeSlotId: slot.id,
      sessionDate: '2026-12-30',
      ticketPrice: '1000',
    });

    await expect(
      sessionsService.createSession(tenantId, eventA.id, {
        venueId: venueB.id,
        timeSlotId: slot.id,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.SESSION_SCHEDULE_CONFLICT });

    await expect(
      sessionsService.createSession(tenantId, eventB.id, {
        venueId: venueA.id,
        timeSlotId: slot.id,
        sessionDate: '2026-12-30',
        ticketPrice: '1000',
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.SESSION_SCHEDULE_CONFLICT });
  });
});

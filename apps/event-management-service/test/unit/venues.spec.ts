import { jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '../../src/common/constants/error-codes.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { VenuesService } from '../../src/venues/venues.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const VENUE_ID = '33333333-3333-4333-8333-333333333333';

function makeVenueRow(overrides: Record<string, unknown> = {}) {
  return {
    id: VENUE_ID,
    tenant_id: TENANT_A,
    is_catalog: false,
    is_active: true,
    tenantId: TENANT_A,
    isCatalog: false,
    isActive: true,
    name: 'Hall A',
    city: 'Tehran',
    address: 'Street 1',
    description: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    seats: [],
    _count: { seats: 0 },
    ...overrides,
  };
}

function makeMockPrisma(tx: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  return {
    $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    venue: {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        makeVenueRow({ ...data, tenant_id: data.tenantId, is_catalog: data.isCatalog }),
      ),
      ...top,
    },
  } as unknown as PrismaService;
}

describe('VenuesService', () => {
  it('creates a tenant-owned venue with isCatalog forced to false', async () => {
    const prisma = makeMockPrisma();
    const service = new VenuesService(prisma);

    const created = await service.createTenantVenue(TENANT_A, {
      name: '  Studio Hall ',
      city: 'Tehran',
      address: 'Main Ave',
    });

    expect(created.tenantId).toBe(TENANT_A);
    expect(created.isCatalog).toBe(false);
    expect(created.name).toBe('Studio Hall');
    expect(created.capacity).toBe(0);
  });

  it('lists only active catalog venues for organizers', async () => {
    const findMany = jest.fn(async () => [
      makeVenueRow({ tenantId: null, isCatalog: true, isActive: true }),
    ]);
    const prisma = makeMockPrisma({}, { findMany });
    const service = new VenuesService(prisma);

    const result = await service.listActiveCatalogVenues('Tehran');
    expect(result).toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isCatalog: true, isActive: true }),
      }),
    );
  });

  it('forbids tenant from modifying or deleting catalog venue and catalog seats', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => [
        makeVenueRow({ tenant_id: null, is_catalog: true }),
      ]),
      session: { count: jest.fn(async () => 0) },
    };
    const service = new VenuesService(makeMockPrisma(tx));

    await expect(
      service.updateTenantVenue(TENANT_A, VENUE_ID, { name: 'Hacked' }),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.CATALOG_VENUE_READ_ONLY,
    });

    await expect(
      service.replaceTenantVenueSeats(TENANT_A, VENUE_ID, [{ rowLabel: 'a', seatNumber: 1 }]),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.CATALOG_VENUE_READ_ONLY,
    });

    await expect(service.deleteTenantVenue(TENANT_A, VENUE_ID)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.CATALOG_VENUE_READ_ONLY,
    });
  });

  it('blocks cross-tenant access to another tenant private venue', async () => {
    const findUnique = jest.fn(async () => makeVenueRow({ tenantId: TENANT_B, isCatalog: false }));
    const service = new VenuesService(makeMockPrisma({}, { findUnique }));

    await expect(service.getTenantOrActiveCatalogVenue(TENANT_A, VENUE_ID)).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.VENUE_NOT_FOUND,
    });
  });

  it('rejects duplicate normalized seats and validates seatNumber within PostgreSQL INTEGER range (1..2147483647)', async () => {
    const rejectService = new VenuesService(makeMockPrisma({}));

    await expect(
      rejectService.replaceTenantVenueSeats(TENANT_A, VENUE_ID, [
        { rowLabel: ' a ', seatNumber: 1 },
        { rowLabel: 'A', seatNumber: 1 },
      ]),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.DUPLICATE_SEAT,
    });

    for (const invalidSeatNumber of [0, -1, 1.5, 2_147_483_648]) {
      await expect(
        rejectService.replaceTenantVenueSeats(TENANT_A, VENUE_ID, [
          { rowLabel: 'A', seatNumber: invalidSeatNumber },
        ]),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        code: ERROR_CODES.INVALID_SEAT_LAYOUT,
      });
    }

    const createMany = jest.fn(async () => ({ count: 2 }));
    const txValid = {
      $queryRaw: jest.fn(async () => [makeVenueRow()]),
      session: { count: jest.fn(async () => 0) },
      seat: {
        deleteMany: jest.fn(async () => ({ count: 0 })),
        createMany,
      },
      venue: {
        findUniqueOrThrow: jest.fn(async () =>
          makeVenueRow({
            seats: [
              { id: 's1', venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1, createdAt: new Date(), updatedAt: new Date() },
              { id: 's2', venueId: VENUE_ID, rowLabel: 'A', seatNumber: 2_147_483_647, createdAt: new Date(), updatedAt: new Date() },
            ],
          }),
        ),
      },
    };
    const validResult = await new VenuesService(makeMockPrisma(txValid)).replaceTenantVenueSeats(
      TENANT_A,
      VENUE_ID,
      [
        { rowLabel: 'a', seatNumber: 1 },
        { rowLabel: 'A', seatNumber: 2_147_483_647 },
      ],
    );
    expect(validResult.capacity).toBe(2);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        { venueId: VENUE_ID, rowLabel: 'A', seatNumber: 1 },
        { venueId: VENUE_ID, rowLabel: 'A', seatNumber: 2_147_483_647 },
      ],
    });
  });

  it('blocks venue editing when SCHEDULED session exists and allows when none exist', async () => {
    const txLocked = {
      $queryRaw: jest.fn(async () => [makeVenueRow()]),
      session: { count: jest.fn(async () => 1) },
      venue: { update: jest.fn() },
    };
    await expect(
      new VenuesService(makeMockPrisma(txLocked)).updateTenantVenue(TENANT_A, VENUE_ID, {
        name: 'New Name',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.VENUE_IN_USE,
    });

    const txFree = {
      $queryRaw: jest.fn(async () => [makeVenueRow()]),
      session: { count: jest.fn(async () => 0) },
      venue: { update: jest.fn(async () => makeVenueRow({ name: 'New Name' })) },
    };
    const updated = await new VenuesService(makeMockPrisma(txFree)).updateTenantVenue(
      TENANT_A,
      VENUE_ID,
      { name: 'New Name' },
    );
    expect(updated.name).toBe('New Name');
  });

  it('prevents physical deletion of a venue with historical sessions', async () => {
    const tx = {
      $queryRaw: jest.fn(async () => [makeVenueRow()]),
      session: { count: jest.fn(async () => 2) },
      seat: { deleteMany: jest.fn() },
      venue: { delete: jest.fn() },
    };
    const service = new VenuesService(makeMockPrisma(tx));

    await expect(service.deleteTenantVenue(TENANT_A, VENUE_ID)).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: ERROR_CODES.VENUE_HAS_HISTORY,
    });
    expect(tx.venue.delete).not.toHaveBeenCalled();
  });

  it('rejects seat replacement exceeding MAX_SEATS_PER_SESSION (5,000)', async () => {
    const service = new VenuesService(makeMockPrisma({}));
    const seats = Array.from({ length: 5_001 }, (_, idx) => ({
      rowLabel: 'A',
      seatNumber: idx + 1,
    }));

    await expect(
      service.replaceTenantVenueSeats(TENANT_A, VENUE_ID, seats),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: ERROR_CODES.INVALID_SEAT_LAYOUT,
    });
  });
});

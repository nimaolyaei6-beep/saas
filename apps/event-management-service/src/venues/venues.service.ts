import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { MAX_SEATS_PER_SESSION } from '../common/constants/inventory-limits.js';
import { AppException } from '../common/exceptions/app.exception.js';
import {
  isCheckConstraintError,
  isForeignKeyConstraintError,
  isUniqueConstraintError,
} from '../common/utils/prisma-error.util.js';
import { normalizeRowLabel } from '../common/utils/time-format.util.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  MAX_PG_INTEGER,
  type CreateVenueDto,
  type SeatInputDto,
  type UpdateVenueDto,
} from './dto/venue.dto.js';

export interface SeatResponse {
  id: string;
  venueId: string;
  rowLabel: string;
  seatNumber: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface VenueResponse {
  id: string;
  tenantId: string | null;
  isCatalog: boolean;
  name: string;
  city: string;
  address: string;
  description: string | null;
  isActive: boolean;
  capacity: number;
  createdAt: Date;
  updatedAt: Date;
  seats?: SeatResponse[];
}

function validateNonEmptyText(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new AppException(
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} must not be empty or whitespace`,
      HttpStatus.BAD_REQUEST,
    );
  }
  return trimmed;
}

function normalizeAndValidateSeats(
  seats: SeatInputDto[],
): Array<{ rowLabel: string; seatNumber: number }> {
  if (seats.length > MAX_SEATS_PER_SESSION) {
    throw new AppException(
      ERROR_CODES.INVALID_SEAT_LAYOUT,
      `A venue cannot have more than ${MAX_SEATS_PER_SESSION} seats (received ${seats.length})`,
      HttpStatus.BAD_REQUEST,
    );
  }
  const seen = new Set<string>();
  const normalized: Array<{ rowLabel: string; seatNumber: number }> = [];

  for (const seat of seats) {
    const rowLabel = normalizeRowLabel(seat.rowLabel);
    if (rowLabel.length === 0 || rowLabel.length > 20) {
      throw new AppException(
        ERROR_CODES.INVALID_SEAT_LAYOUT,
        'Seat rowLabel must be between 1 and 20 non-whitespace characters',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      !Number.isInteger(seat.seatNumber) ||
      seat.seatNumber <= 0 ||
      seat.seatNumber > MAX_PG_INTEGER
    ) {
      throw new AppException(
        ERROR_CODES.INVALID_SEAT_LAYOUT,
        `Seat number must be an integer between 1 and ${MAX_PG_INTEGER}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const key = `${rowLabel}::${seat.seatNumber}`;
    if (seen.has(key)) {
      throw new AppException(
        ERROR_CODES.DUPLICATE_SEAT,
        `Duplicate seat (${rowLabel}, ${seat.seatNumber}) in layout payload`,
        HttpStatus.CONFLICT,
      );
    }
    seen.add(key);
    normalized.push({ rowLabel, seatNumber: seat.seatNumber });
  }

  return normalized;
}

function mapVenue(
  venue: {
    id: string;
    tenantId: string | null;
    isCatalog: boolean;
    name: string;
    city: string;
    address: string;
    description: string | null;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
    _count?: { seats: number };
    seats?: SeatResponse[];
  },
): VenueResponse {
  const capacity = venue.seats ? venue.seats.length : (venue._count?.seats ?? 0);
  return {
    id: venue.id,
    tenantId: venue.tenantId,
    isCatalog: venue.isCatalog,
    name: venue.name,
    city: venue.city,
    address: venue.address,
    description: venue.description,
    isActive: venue.isActive,
    capacity,
    createdAt: venue.createdAt,
    updatedAt: venue.updatedAt,
    ...(venue.seats ? { seats: venue.seats } : {}),
  };
}

@Injectable()
export class VenuesService {
  constructor(private readonly prisma: PrismaService) {}

  async listActiveCatalogVenues(city?: string): Promise<VenueResponse[]> {
    const cityFilter = city?.trim();
    const venues = await this.prisma.venue.findMany({
      where: {
        isCatalog: true,
        isActive: true,
        ...(cityFilter
          ? { city: { equals: cityFilter, mode: 'insensitive' as const } }
          : {}),
      },
      include: {
        seats: { orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }] },
      },
      orderBy: [{ city: 'asc' }, { name: 'asc' }],
    });

    return venues.map(mapVenue);
  }

  async listTenantVenues(tenantId: string): Promise<VenueResponse[]> {
    const venues = await this.prisma.venue.findMany({
      where: {
        isCatalog: false,
        tenantId,
      },
      include: {
        _count: { select: { seats: true } },
      },
      orderBy: [{ createdAt: 'desc' }],
    });

    return venues.map(mapVenue);
  }

  async createTenantVenue(
    tenantId: string,
    dto: CreateVenueDto,
  ): Promise<VenueResponse> {
    const created = await this.prisma.venue.create({
      data: {
        tenantId,
        isCatalog: false,
        name: validateNonEmptyText(dto.name, 'name'),
        city: validateNonEmptyText(dto.city, 'city'),
        address: validateNonEmptyText(dto.address, 'address'),
        description: dto.description?.trim() ?? null,
        isActive: true,
      },
      include: { _count: { select: { seats: true } } },
    });

    return mapVenue(created);
  }

  async getTenantOrActiveCatalogVenue(
    tenantId: string,
    venueId: string,
  ): Promise<VenueResponse> {
    const venue = await this.prisma.venue.findUnique({
      where: { id: venueId },
      include: {
        seats: { orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }] },
      },
    });

    if (!venue) {
      throw new AppException(
        ERROR_CODES.VENUE_NOT_FOUND,
        'Venue not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const isOwnVenue = !venue.isCatalog && venue.tenantId === tenantId;
    const isSelectableCatalog = venue.isCatalog && venue.isActive;
    if (!isOwnVenue && !isSelectableCatalog) {
      throw new AppException(
        ERROR_CODES.VENUE_NOT_FOUND,
        'Venue not found',
        HttpStatus.NOT_FOUND,
      );
    }

    return mapVenue(venue);
  }

  async updateTenantVenue(
    tenantId: string,
    venueId: string,
    dto: UpdateVenueDto,
  ): Promise<VenueResponse> {
    return this.prisma.$transaction(async (tx) => {
      const venue = await this.lockVenueOrThrow(tx, venueId);
      this.assertTenantOwnsVenue(venue, tenantId);
      await this.assertNoScheduledSessions(tx, venue.id);

      const updated = await tx.venue.update({
        where: { id: venue.id },
        data: this.buildVenueUpdateData(dto),
        include: {
          seats: { orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }] },
        },
      });

      return mapVenue(updated);
    });
  }

  async replaceTenantVenueSeats(
    tenantId: string,
    venueId: string,
    seats: SeatInputDto[],
  ): Promise<VenueResponse> {
    const normalizedSeats = normalizeAndValidateSeats(seats);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const venue = await this.lockVenueOrThrow(tx, venueId);
        this.assertTenantOwnsVenue(venue, tenantId);
        await this.assertNoScheduledSessions(tx, venue.id);

        await tx.seat.deleteMany({ where: { venueId: venue.id } });
        if (normalizedSeats.length > 0) {
          await tx.seat.createMany({
            data: normalizedSeats.map((s) => ({
              venueId: venue.id,
              rowLabel: s.rowLabel,
              seatNumber: s.seatNumber,
            })),
          });
        }

        const updated = await tx.venue.findUniqueOrThrow({
          where: { id: venue.id },
          include: {
            seats: { orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }] },
          },
        });

        return mapVenue(updated);
      });
    } catch (error) {
      if (isUniqueConstraintError(error, 'seats_venue_row_number_key')) {
        throw new AppException(
          ERROR_CODES.DUPLICATE_SEAT,
          'Duplicate seat (rowLabel, seatNumber) in venue',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.INVALID_SEAT_LAYOUT,
          'Seat layout violates database constraints',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }
  }

  async deleteTenantVenue(tenantId: string, venueId: string): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const venue = await this.lockVenueOrThrow(tx, venueId);
        this.assertTenantOwnsVenue(venue, tenantId);
        await this.assertNoAnySessions(tx, venue.id);

        await tx.seat.deleteMany({ where: { venueId: venue.id } });
        await tx.venue.delete({ where: { id: venue.id } });
      });
    } catch (error) {
      if (isForeignKeyConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.VENUE_HAS_HISTORY,
          'Venue has historical sessions and cannot be deleted; archive it instead',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  // -------------------- Platform Admin Catalog Methods --------------------

  async listAllCatalogVenues(): Promise<VenueResponse[]> {
    const venues = await this.prisma.venue.findMany({
      where: { isCatalog: true },
      include: {
        seats: { orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }] },
      },
      orderBy: [{ city: 'asc' }, { name: 'asc' }],
    });

    return venues.map(mapVenue);
  }

  async createCatalogVenue(dto: CreateVenueDto): Promise<VenueResponse> {
    const created = await this.prisma.venue.create({
      data: {
        tenantId: null,
        isCatalog: true,
        name: validateNonEmptyText(dto.name, 'name'),
        city: validateNonEmptyText(dto.city, 'city'),
        address: validateNonEmptyText(dto.address, 'address'),
        description: dto.description?.trim() ?? null,
        isActive: true,
      },
      include: { _count: { select: { seats: true } } },
    });

    return mapVenue(created);
  }

  async updateCatalogVenue(
    venueId: string,
    dto: UpdateVenueDto,
  ): Promise<VenueResponse> {
    return this.prisma.$transaction(async (tx) => {
      const venue = await this.lockVenueOrThrow(tx, venueId);
      if (!venue.isCatalog) {
        throw new AppException(
          ERROR_CODES.VENUE_NOT_FOUND,
          'Catalog venue not found',
          HttpStatus.NOT_FOUND,
        );
      }
      await this.assertNoScheduledSessions(tx, venue.id);

      const updated = await tx.venue.update({
        where: { id: venue.id },
        data: this.buildVenueUpdateData(dto),
        include: {
          seats: { orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }] },
        },
      });

      return mapVenue(updated);
    });
  }

  async replaceCatalogVenueSeats(
    venueId: string,
    seats: SeatInputDto[],
  ): Promise<VenueResponse> {
    const normalizedSeats = normalizeAndValidateSeats(seats);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const venue = await this.lockVenueOrThrow(tx, venueId);
        if (!venue.isCatalog) {
          throw new AppException(
            ERROR_CODES.VENUE_NOT_FOUND,
            'Catalog venue not found',
            HttpStatus.NOT_FOUND,
          );
        }
        await this.assertNoScheduledSessions(tx, venue.id);

        await tx.seat.deleteMany({ where: { venueId: venue.id } });
        if (normalizedSeats.length > 0) {
          await tx.seat.createMany({
            data: normalizedSeats.map((s) => ({
              venueId: venue.id,
              rowLabel: s.rowLabel,
              seatNumber: s.seatNumber,
            })),
          });
        }

        const updated = await tx.venue.findUniqueOrThrow({
          where: { id: venue.id },
          include: {
            seats: { orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }] },
          },
        });

        return mapVenue(updated);
      });
    } catch (error) {
      if (isUniqueConstraintError(error, 'seats_venue_row_number_key')) {
        throw new AppException(
          ERROR_CODES.DUPLICATE_SEAT,
          'Duplicate seat (rowLabel, seatNumber) in catalog venue',
          HttpStatus.CONFLICT,
        );
      }
      if (isCheckConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.INVALID_SEAT_LAYOUT,
          'Seat layout violates database constraints',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }
  }

  async archiveCatalogVenue(venueId: string): Promise<VenueResponse> {
    return this.prisma.$transaction(async (tx) => {
      const venue = await this.lockVenueOrThrow(tx, venueId);
      if (!venue.isCatalog) {
        throw new AppException(
          ERROR_CODES.VENUE_NOT_FOUND,
          'Catalog venue not found',
          HttpStatus.NOT_FOUND,
        );
      }
      await this.assertNoScheduledSessions(tx, venue.id);

      const updated = await tx.venue.update({
        where: { id: venue.id },
        data: { isActive: false },
        include: {
          seats: { orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }] },
        },
      });

      return mapVenue(updated);
    });
  }

  async deleteCatalogVenue(venueId: string): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const venue = await this.lockVenueOrThrow(tx, venueId);
        if (!venue.isCatalog) {
          throw new AppException(
            ERROR_CODES.VENUE_NOT_FOUND,
            'Catalog venue not found',
            HttpStatus.NOT_FOUND,
          );
        }
        await this.assertNoAnySessions(tx, venue.id);

        await tx.seat.deleteMany({ where: { venueId: venue.id } });
        await tx.venue.delete({ where: { id: venue.id } });
      });
    } catch (error) {
      if (isForeignKeyConstraintError(error)) {
        throw new AppException(
          ERROR_CODES.VENUE_HAS_HISTORY,
          'Catalog venue has historical sessions and cannot be deleted; archive it instead',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  // -------------------- Transactional Locking Helpers --------------------

  private async lockVenueOrThrow(
    tx: Prisma.TransactionClient,
    venueId: string,
  ): Promise<{ id: string; tenantId: string | null; isCatalog: boolean; isActive: boolean }> {
    const locked = await tx.$queryRaw<
      Array<{ id: string; tenant_id: string | null; is_catalog: boolean; is_active: boolean }>
    >`SELECT id, tenant_id, is_catalog, is_active FROM venues WHERE id = ${venueId}::uuid FOR UPDATE`;

    const row = locked[0];
    if (!row) {
      throw new AppException(
        ERROR_CODES.VENUE_NOT_FOUND,
        'Venue not found',
        HttpStatus.NOT_FOUND,
      );
    }

    return {
      id: row.id,
      tenantId: row.tenant_id,
      isCatalog: row.is_catalog,
      isActive: row.is_active,
    };
  }

  private assertTenantOwnsVenue(
    venue: { tenantId: string | null; isCatalog: boolean },
    tenantId: string,
  ): void {
    if (venue.isCatalog) {
      throw new AppException(
        ERROR_CODES.CATALOG_VENUE_READ_ONLY,
        'System catalog venues are read-only for tenants and can only be managed by a PLATFORM_ADMIN',
        HttpStatus.FORBIDDEN,
      );
    }
    if (venue.tenantId !== tenantId) {
      throw new AppException(
        ERROR_CODES.VENUE_NOT_FOUND,
        'Venue not found',
        HttpStatus.NOT_FOUND,
      );
    }
  }

  private async assertNoScheduledSessions(
    tx: Prisma.TransactionClient,
    venueId: string,
  ): Promise<void> {
    const count = await tx.session.count({
      where: {
        venueId,
        status: 'SCHEDULED',
      },
    });
    if (count > 0) {
      throw new AppException(
        ERROR_CODES.VENUE_IN_USE,
        'Venue cannot be modified or archived while it has SCHEDULED sessions',
        HttpStatus.CONFLICT,
      );
    }
  }

  private async assertNoAnySessions(
    tx: Prisma.TransactionClient,
    venueId: string,
  ): Promise<void> {
    const count = await tx.session.count({
      where: { venueId },
    });
    if (count > 0) {
      throw new AppException(
        ERROR_CODES.VENUE_HAS_HISTORY,
        'Venue is referenced by historical sessions and cannot be deleted; archive it by setting isActive to false',
        HttpStatus.CONFLICT,
      );
    }
  }

  private buildVenueUpdateData(dto: UpdateVenueDto): Prisma.VenueUpdateInput {
    const data: Prisma.VenueUpdateInput = {};
    if (dto.name !== undefined) data.name = validateNonEmptyText(dto.name, 'name');
    if (dto.city !== undefined) data.city = validateNonEmptyText(dto.city, 'city');
    if (dto.address !== undefined) data.address = validateNonEmptyText(dto.address, 'address');
    if (dto.description !== undefined) {
      data.description = dto.description === null ? null : dto.description.trim();
    }
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    return data;
  }
}

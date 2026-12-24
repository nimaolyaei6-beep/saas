import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { RequireSystemRoles } from '../auth/decorators/system-roles.decorator.js';
import { SystemRolesGuard } from '../auth/guards/system-roles.guard.js';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import {
  CatalogVenueQueryDto,
  CreateVenueDto,
  ReplaceSeatsDto,
  UpdateVenueDto,
} from './dto/venue.dto.js';
import { VenuesService, type VenueResponse } from './venues.service.js';

@ApiTags('Venue Catalog (Read-Only)')
@ApiBearerAuth()
@Controller('venues/catalog')
export class VenueCatalogController {
  constructor(private readonly venuesService: VenuesService) {}

  @Get()
  @ResponseMessage('Active catalog venues retrieved successfully')
  @ApiOperation({ summary: 'Browse active system-managed catalog venues with optional city filter' })
  @ApiOkResponse({ description: 'List of active catalog venues with computed capacity and seats' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  async listCatalog(@Query() query: CatalogVenueQueryDto): Promise<VenueResponse[]> {
    return this.venuesService.listActiveCatalogVenues(query.city);
  }
}

@ApiTags('Tenant Venues & Seats')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId/venues')
export class TenantVenuesController {
  constructor(private readonly venuesService: VenuesService) {}

  @Get()
  @ResponseMessage('Tenant venues retrieved successfully')
  @ApiOperation({ summary: 'List custom venues owned by the tenant' })
  @ApiOkResponse({ description: 'Tenant-owned venues' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async list(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
  ): Promise<VenueResponse[]> {
    return this.venuesService.listTenantVenues(tenantId);
  }

  @Post()
  @ResponseMessage('Tenant venue created successfully')
  @ApiOperation({ summary: 'Create a custom venue owned by the tenant' })
  @ApiCreatedResponse({ description: 'Created venue' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async create(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Body() dto: CreateVenueDto,
  ): Promise<VenueResponse> {
    return this.venuesService.createTenantVenue(tenantId, dto);
  }

  @Get(':venueId')
  @ResponseMessage('Venue retrieved successfully')
  @ApiOperation({ summary: 'Retrieve a tenant-owned venue or an active catalog venue' })
  @ApiOkResponse({ description: 'Venue details with computed capacity and seats' })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  async getOne(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('venueId', new ParseUUIDPipe({ version: '4' })) venueId: string,
  ): Promise<VenueResponse> {
    return this.venuesService.getTenantOrActiveCatalogVenue(tenantId, venueId);
  }

  @Patch(':venueId')
  @ResponseMessage('Tenant venue updated successfully')
  @ApiOperation({ summary: 'Update or archive a tenant-owned venue (blocked when SCHEDULED sessions exist)' })
  @ApiOkResponse({ description: 'Updated venue' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async update(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('venueId', new ParseUUIDPipe({ version: '4' })) venueId: string,
    @Body() dto: UpdateVenueDto,
  ): Promise<VenueResponse> {
    return this.venuesService.updateTenantVenue(tenantId, venueId, dto);
  }

  @Put(':venueId/seats')
  @ResponseMessage('Tenant venue seat layout updated successfully')
  @ApiOperation({ summary: 'Transactionally replace seat layout of a tenant-owned venue (blocked when SCHEDULED sessions exist)' })
  @ApiOkResponse({ description: 'Venue with updated seats and computed capacity' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async replaceSeats(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('venueId', new ParseUUIDPipe({ version: '4' })) venueId: string,
    @Body() dto: ReplaceSeatsDto,
  ): Promise<VenueResponse> {
    return this.venuesService.replaceTenantVenueSeats(tenantId, venueId, dto.seats);
  }

  @Delete(':venueId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Tenant venue deleted successfully')
  @ApiOperation({ summary: 'Delete a tenant-owned venue only when no historical sessions reference it' })
  @ApiOkResponse({ description: 'Venue deleted' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async remove(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('venueId', new ParseUUIDPipe({ version: '4' })) venueId: string,
  ): Promise<{ deleted: true }> {
    await this.venuesService.deleteTenantVenue(tenantId, venueId);
    return { deleted: true };
  }
}

@ApiTags('Admin Venue Catalog')
@ApiBearerAuth()
@UseGuards(SystemRolesGuard)
@RequireSystemRoles('PLATFORM_ADMIN')
@Controller('admin/venue-catalog')
export class AdminVenueCatalogController {
  constructor(private readonly venuesService: VenuesService) {}

  @Get()
  @ResponseMessage('All catalog venues retrieved successfully')
  @ApiOperation({ summary: 'List all system catalog venues (active and inactive) — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'Catalog venues' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async list(): Promise<VenueResponse[]> {
    return this.venuesService.listAllCatalogVenues();
  }

  @Post()
  @ResponseMessage('Catalog venue created successfully')
  @ApiOperation({ summary: 'Create a system catalog venue — PLATFORM_ADMIN only' })
  @ApiCreatedResponse({ description: 'Created catalog venue' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  async create(@Body() dto: CreateVenueDto): Promise<VenueResponse> {
    return this.venuesService.createCatalogVenue(dto);
  }

  @Patch(':venueId')
  @ResponseMessage('Catalog venue updated successfully')
  @ApiOperation({ summary: 'Update a system catalog venue (blocked when SCHEDULED sessions exist) — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'Updated catalog venue' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async update(
    @Param('venueId', new ParseUUIDPipe({ version: '4' })) venueId: string,
    @Body() dto: UpdateVenueDto,
  ): Promise<VenueResponse> {
    return this.venuesService.updateCatalogVenue(venueId, dto);
  }

  @Put(':venueId/seats')
  @ResponseMessage('Catalog venue seat layout updated successfully')
  @ApiOperation({ summary: 'Transactionally replace seat layout of a catalog venue — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'Updated catalog venue with seats' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async replaceSeats(
    @Param('venueId', new ParseUUIDPipe({ version: '4' })) venueId: string,
    @Body() dto: ReplaceSeatsDto,
  ): Promise<VenueResponse> {
    return this.venuesService.replaceCatalogVenueSeats(venueId, dto.seats);
  }

  @Post(':venueId/archive')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Catalog venue archived successfully')
  @ApiOperation({ summary: 'Archive (deactivate) a catalog venue (blocked when SCHEDULED sessions exist) — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'Archived catalog venue' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async archive(
    @Param('venueId', new ParseUUIDPipe({ version: '4' })) venueId: string,
  ): Promise<VenueResponse> {
    return this.venuesService.archiveCatalogVenue(venueId);
  }

  @Delete(':venueId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Catalog venue deleted successfully')
  @ApiOperation({ summary: 'Delete a catalog venue only when no sessions reference it — PLATFORM_ADMIN only' })
  @ApiOkResponse({ description: 'Catalog venue deleted' })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async remove(
    @Param('venueId', new ParseUUIDPipe({ version: '4' })) venueId: string,
  ): Promise<{ deleted: true }> {
    await this.venuesService.deleteCatalogVenue(venueId);
    return { deleted: true };
  }
}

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
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ApiErrorEnvelopeDto } from '../common/dto/api-response.dto.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { CreateSegmentDto, UpdateSegmentDto } from './dto/segment.dto.js';
import { SegmentsService } from './segments.service.js';

@ApiTags('Segments')
@ApiBearerAuth()
@UseGuards(TenantAccessGuard)
@Controller('tenants/:tenantId/segments')
export class SegmentsController {
  constructor(private readonly segmentsService: SegmentsService) {}

  @Get()
  @ResponseMessage('Segments retrieved successfully')
  @ApiOperation({ summary: 'List tenant-owned customer segments (paginated)' })
  @ApiUnauthorizedResponse({ type: ApiErrorEnvelopeDto })
  @ApiForbiddenResponse({ type: ApiErrorEnvelopeDto })
  listSegments(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.segmentsService.listSegments(tenantId, query);
  }

  @Get(':segmentId/recipient-count')
  @ResponseMessage('Segment recipient count retrieved successfully')
  @ApiOperation({ summary: 'Get the dynamic count of customers matching a tenant segment' })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  getSegmentRecipientCount(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('segmentId', new ParseUUIDPipe({ version: '4' })) segmentId: string,
  ) {
    return this.segmentsService.getSegmentRecipientCount(tenantId, segmentId);
  }

  @Post()
  @ResponseMessage('Segment created successfully')
  @ApiOperation({ summary: 'Create a customer segment using strict simple rules' })
  @ApiCreatedResponse({ description: 'Created segment' })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  createSegment(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Body() dto: CreateSegmentDto,
  ) {
    return this.segmentsService.createSegment(tenantId, dto);
  }

  @Patch(':segmentId')
  @ResponseMessage('Segment updated successfully')
  @ApiOperation({ summary: 'Update a tenant-owned customer segment' })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  updateSegment(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('segmentId', new ParseUUIDPipe({ version: '4' })) segmentId: string,
    @Body() dto: UpdateSegmentDto,
  ) {
    return this.segmentsService.updateSegment(tenantId, segmentId, dto);
  }

  @Delete(':segmentId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an unreferenced tenant-owned customer segment' })
  @ApiNoContentResponse({ description: 'Segment deleted' })
  @ApiNotFoundResponse({ type: ApiErrorEnvelopeDto })
  @ApiConflictResponse({ type: ApiErrorEnvelopeDto })
  async deleteSegment(
    @Param('tenantId', new ParseUUIDPipe({ version: '4' })) tenantId: string,
    @Param('segmentId', new ParseUUIDPipe({ version: '4' })) segmentId: string,
  ): Promise<void> {
    await this.segmentsService.deleteSegment(tenantId, segmentId);
  }
}

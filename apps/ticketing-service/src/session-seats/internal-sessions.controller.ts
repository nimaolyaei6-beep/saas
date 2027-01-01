import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { InternalServiceKeyGuard } from '../auth/guards/internal-service-key.guard.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { INTERNAL_SERVICE_KEY_HEADER } from '../identity-client/identity-client.service.js';
import {
  CloseSalesDto,
  RetireInventoryDto,
  SessionInventorySummaryBatchRequestDto,
  SyncInventoryDto,
} from './dto/session-seat.dto.js';
import { SessionSeatsService } from './session-seats.service.js';

@ApiTags('Internal Sessions')
@ApiHeader({
  name: INTERNAL_SERVICE_KEY_HEADER,
  description: 'Shared internal service key for backend-to-backend calls',
  required: true,
})
@Public()
@UseGuards(InternalServiceKeyGuard)
@Controller('internal/sessions')
export class InternalSessionsController {
  constructor(private readonly sessionSeatsService: SessionSeatsService) {}

  @Put('inventory')
  @ResponseMessage('Session inventory synchronized successfully')
  @ApiOperation({ summary: 'Idempotently synchronize session seat inventory' })
  syncInventory(@Body() dto: SyncInventoryDto) {
    return this.sessionSeatsService.syncInventory(dto);
  }

  @Post('close-sales')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Session sales closed successfully')
  @ApiOperation({
    summary: 'Durably close sales, write tombstones, and expire pending orders',
  })
  closeSales(@Body() dto: CloseSalesDto) {
    return this.sessionSeatsService.closeSales(dto);
  }

  @Post('inventory-summary')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Session inventory summaries retrieved successfully')
  @ApiOperation({
    summary:
      'Summarize seat inventory (sold, active reserved, available) for multiple sessions after lazy expiry',
  })
  getInventorySummariesBatch(@Body() dto: SessionInventorySummaryBatchRequestDto) {
    return this.sessionSeatsService.getInventorySummariesBatch(dto.sessionIds);
  }

  @Get(':sessionId/inventory-summary')
  @ResponseMessage('Session inventory summary retrieved successfully')
  @ApiOperation({
    summary:
      'Summarize seat inventory (sold, active reserved, available) for one session after lazy expiry',
  })
  getInventorySummary(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.sessionSeatsService.getInventorySummary(sessionId);
  }

  @Post(':sessionId/retire-inventory')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Session inventory retired successfully')
  @ApiOperation({
    summary: 'Durably retire inventory for a deleted or uncommitted session',
  })
  retireInventory(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Body() dto: RetireInventoryDto,
  ) {
    return this.sessionSeatsService.retireInventory(sessionId, dto);
  }
}

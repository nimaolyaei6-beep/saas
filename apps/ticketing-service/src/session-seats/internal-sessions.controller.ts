import {
  Body,
  Controller,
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

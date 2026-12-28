import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { SessionSeatsService } from './session-seats.service.js';

@ApiTags('Public Sessions')
@Public()
@Controller('public/sessions')
export class PublicSessionSeatsController {
  constructor(private readonly sessionSeatsService: SessionSeatsService) {}

  @Get(':sessionId/seats')
  @ResponseMessage('Session seats retrieved successfully')
  @ApiOperation({
    summary: 'List public seat availability for a published scheduled session',
  })
  getPublicSessionSeats(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.sessionSeatsService.getPublicSessionSeats(sessionId);
  }
}

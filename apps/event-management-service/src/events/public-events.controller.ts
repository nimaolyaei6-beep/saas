import { Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { PublicEventQueryDto } from './dto/public-event-query.dto.js';
import { EventsService } from './events.service.js';

@ApiTags('Public Events')
@Public()
@Controller('public/events')
export class PublicEventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Get()
  @ResponseMessage('Published events retrieved successfully')
  @ApiOperation({ summary: 'List paginated published events' })
  listPublishedEvents(@Query() query: PublicEventQueryDto) {
    return this.eventsService.listPublishedEvents(query);
  }

  @Get('cities')
  @ResponseMessage('Available event cities retrieved successfully')
  @ApiOperation({ summary: 'List distinct venue cities with scheduled sessions for published events' })
  listPublishedEventCities() {
    return this.eventsService.listPublishedEventCities();
  }

  @Get('posters/:posterKey')
  @ApiOperation({ summary: 'Serve a public event poster image' })
  async getPoster(
    @Param('posterKey') posterKey: string,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, contentType } = await this.eventsService.getPublicPoster(posterKey);
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.send(buffer);
  }

  @Get(':eventId')
  @ResponseMessage('Published event retrieved successfully')
  @ApiOperation({ summary: 'Get details of a single published event' })
  getPublishedEvent(
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
  ) {
    return this.eventsService.getPublishedEvent(eventId);
  }

  @Get(':eventId/sessions')
  @ResponseMessage('Published event sessions retrieved successfully')
  @ApiOperation({ summary: 'List scheduled sessions for a published event' })
  listPublishedEventSessions(
    @Param('eventId', new ParseUUIDPipe({ version: '4' })) eventId: string,
  ) {
    return this.eventsService.listPublishedEventSessions(eventId);
  }
}

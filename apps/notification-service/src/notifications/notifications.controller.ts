import {
  Controller,
  Get,
  HttpStatus,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.types.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { NotificationsService } from './notifications.service.js';

@ApiTags('Customer Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @ResponseMessage('Notifications retrieved successfully')
  @ApiOperation({
    summary: 'List authenticated customer In-App notifications',
    description:
      'Returns only IN_APP notifications belonging to the authenticated user, newest first. SMS_MOCK records are never included.',
  })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ) {
    return this.notificationsService.listUserNotifications(
      user.id,
      query.page,
      query.limit,
    );
  }

  @Get('unread')
  @ResponseMessage('Unread notifications retrieved successfully')
  @ApiOperation({
    summary: 'List authenticated customer unread In-App notifications',
    description:
      'Returns only IN_APP notifications belonging to the authenticated user with status SUCCESS and read_at IS NULL.',
  })
  listUnread(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ) {
    return this.notificationsService.listUnreadUserNotifications(
      user.id,
      query.page,
      query.limit,
    );
  }

  @Patch(':notificationId/read')
  @ResponseMessage('Notification marked as read')
  @ApiParam({ name: 'notificationId', description: 'Notification UUID (supports UUIDv5)' })
  @ApiOperation({
    summary: 'Mark an In-App notification as read',
    description:
      'Sets read_at once for the authenticated user IN_APP notification. Repeated requests preserve the original timestamp. SMS_MOCK records cannot be marked as read.',
  })
  markAsRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('notificationId') notificationId: string,
  ) {
    if (!isUUID(notificationId)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_ERROR,
        'A valid notificationId UUID path parameter is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    return this.notificationsService.markNotificationAsRead(
      user.id,
      notificationId,
    );
  }
}

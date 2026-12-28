import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.types.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { CreateOrderDto, OrderListQueryDto } from './dto/order.dto.js';
import { OrdersService } from './orders.service.js';

@ApiTags('Customer Orders')
@ApiBearerAuth()
@Controller()
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post('orders')
  @ResponseMessage('Order created and seats reserved for 10 minutes')
  @ApiOperation({ summary: 'Create a pending order and reserve seats atomically' })
  createOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateOrderDto,
  ) {
    return this.ordersService.createOrder(user.id, dto);
  }

  @Get('orders/:orderId')
  @ResponseMessage('Order retrieved successfully')
  @ApiOperation({ summary: 'Get details of a customer-owned order' })
  getOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orderId', new ParseUUIDPipe({ version: '4' })) orderId: string,
  ) {
    return this.ordersService.getCustomerOrder(user.id, orderId);
  }

  @Get('me/orders')
  @ResponseMessage('Orders retrieved successfully')
  @ApiOperation({ summary: 'List paginated orders for the authenticated customer' })
  listMyOrders(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: OrderListQueryDto,
  ) {
    return this.ordersService.listCustomerOrders(user.id, query);
  }
}

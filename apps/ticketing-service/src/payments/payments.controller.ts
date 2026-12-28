import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.types.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import type { MockPaymentOutcome } from './payment-provider.interface.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('Payments')
@ApiBearerAuth()
@Controller('orders')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
  ) {}

  @Post(':orderId/pay')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Order paid successfully')
  @ApiOperation({
    summary: 'Execute mock payment for a pending order',
    description:
      'In non-production environments, x-mock-payment-outcome (SUCCESS | FAIL) may be supplied to test failure release semantics.',
  })
  @ApiHeader({
    name: 'x-mock-payment-outcome',
    required: false,
    description: 'Non-production only: SUCCESS or FAIL',
  })
  payOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orderId', new ParseUUIDPipe({ version: '4' })) orderId: string,
    @Headers('x-mock-payment-outcome') rawOutcome?: string,
  ) {
    const nodeEnv = this.configService.get('NODE_ENV', { infer: true });
    let simulatedOutcome: MockPaymentOutcome | undefined;

    if (nodeEnv !== 'production' && typeof rawOutcome === 'string' && rawOutcome.trim().length > 0) {
      const normalized = rawOutcome.trim().toUpperCase();
      if (normalized !== 'SUCCESS' && normalized !== 'FAIL') {
        throw new AppException(
          ERROR_CODES.VALIDATION_ERROR,
          'x-mock-payment-outcome must be either SUCCESS or FAIL',
          HttpStatus.BAD_REQUEST,
        );
      }
      simulatedOutcome = normalized;
    }

    return this.paymentsService.payOrder(user.id, orderId, simulatedOutcome);
  }
}

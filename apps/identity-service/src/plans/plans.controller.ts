import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { ResponseMessage } from '../common/decorators/response-message.decorator.js';
import { PlanResponseDto } from './dto/plan-response.dto.js';
import { PlansService } from './plans.service.js';

@ApiTags('Plans')
@Controller('plans')
export class PlansController {
  constructor(private readonly plansService: PlansService) {}

  @Public()
  @Get()
  @ResponseMessage('Active plans retrieved successfully')
  @ApiOperation({ summary: 'List active subscription plans available for new subscriptions' })
  @ApiOkResponse({ type: [PlanResponseDto] })
  async listActive(): Promise<PlanResponseDto[]> {
    return this.plansService.listActivePlans();
  }
}

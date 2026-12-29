import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

export interface GatewayHealthResponse {
  status: 'ok';
  service: 'api-gateway';
  timestamp: string;
}

@ApiTags('Health')
@Controller('health')
export class HealthController {
  @Get()
  @ApiOperation({
    summary: 'API Gateway operational health check (independent of upstream availability)',
  })
  @ApiOkResponse({ description: 'Gateway is running' })
  check(): GatewayHealthResponse {
    return {
      status: 'ok',
      service: 'api-gateway',
      timestamp: new Date().toISOString(),
    };
  }
}

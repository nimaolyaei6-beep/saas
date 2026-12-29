import 'reflect-metadata';
import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { createGatewayApp } from './bootstrap.js';
import { GATEWAY_CONFIG, type GatewayEnvConfig } from './config/env.validation.js';
import { ROUTE_REGISTRY } from './routing/routes.registry.js';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await createGatewayApp();

  const config = app.get<GatewayEnvConfig>(GATEWAY_CONFIG);

  await app.listen(config.API_GATEWAY_PORT, '0.0.0.0');
  logger.log(
    `API Gateway listening on http://0.0.0.0:${config.API_GATEWAY_PORT} (${ROUTE_REGISTRY.length} allowlisted routes)`,
  );
  if (config.SWAGGER_ENABLED) {
    logger.log('Swagger documentation available at /docs');
  }
}

bootstrap().catch((error: unknown) => {
  const logger = new Logger('Bootstrap');
  logger.error(
    `API Gateway failed to start: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});

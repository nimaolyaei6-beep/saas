import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import type { GatewayRouteDefinition } from '../routing/route.types.js';
import { ROUTE_REGISTRY } from '../routing/routes.registry.js';

function toOpenApiPath(gatewayPath: string): string {
  return gatewayPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function extractPathParams(gatewayPath: string): Array<{
  name: string;
  in: 'path';
  required: true;
  schema: { type: 'string' };
}> {
  const matches = gatewayPath.matchAll(/:([A-Za-z0-9_]+)/g);
  return Array.from(matches, (m) => ({
    name: m[1],
    in: 'path' as const,
    required: true as const,
    schema: { type: 'string' as const },
  }));
}

/**
 * Generates an OpenAPI document directly from ROUTE_REGISTRY without inventing
 * unverified downstream DTO schemas or exposing internal endpoints/keys.
 */
export function buildGatewayOpenApiDocument(
  app: INestApplication,
  registry: readonly GatewayRouteDefinition[] = ROUTE_REGISTRY,
): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Event SaaS — API Gateway')
    .setDescription(
      'Single HTTP entry point for the Event SaaS microservices platform. Routes are generated directly from the strict Gateway allowlist registry. Authentication, tenant access, and business validation remain owned by each downstream microservice.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);

  for (const route of registry) {
    const openApiPath = toOpenApiPath(route.gatewayPath);
    const methodKey = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
    if (!document.paths[openApiPath]) {
      document.paths[openApiPath] = {};
    }

    const descriptionLines = [
      `Upstream service: \`${route.service}\``,
      `Source controller: \`${route.sourceController}\``,
      `Authorization: ${route.authorization}`,
    ];
    if (route.notes) {
      descriptionLines.push(`Notes: ${route.notes}`);
    }

    document.paths[openApiPath][methodKey] = {
      tags: [route.service],
      summary: route.summary,
      description: descriptionLines.join('\n\n'),
      parameters: extractPathParams(route.gatewayPath),
      ...(route.authMode !== 'PUBLIC' ? { security: [{ bearer: [] }] } : {}),
      responses: {
        default: {
          description: 'Proxied response from downstream microservice',
        },
      },
    };
  }

  return document;
}

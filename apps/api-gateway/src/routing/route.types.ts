export const GATEWAY_SERVICES = [
  'identity',
  'event-management',
  'ticketing',
  'audience',
  'notification',
] as const;

export type GatewayServiceId = (typeof GATEWAY_SERVICES)[number];

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export type GatewayHttpMethod = (typeof HTTP_METHODS)[number];

export type RouteAuthMode =
  | 'PUBLIC'
  | 'JWT'
  | 'JWT_TENANT'
  | 'JWT_PLATFORM_ADMIN';

export interface GatewayRouteDefinition {
  /** Destination microservice namespace key. */
  readonly service: GatewayServiceId;
  /** Allowed HTTP method. */
  readonly method: GatewayHttpMethod;
  /** External path template exposed by the API Gateway. */
  readonly gatewayPath: string;
  /** Internal path template forwarded to the upstream microservice (single /api/v1 prefix). */
  readonly upstreamPath: string;
  /** Source NestJS controller class name in the target microservice. */
  readonly sourceController: string;
  /**
   * Downstream auth metadata for documentation and OpenAPI generation ONLY.
   * The API Gateway does not enforce JWT, tenant membership, or role checks.
   */
  readonly authMode: RouteAuthMode;
  /** Human-readable description of existing service-level authorization rules. */
  readonly authorization: string;
  /** Short endpoint summary derived from the downstream controller. */
  readonly summary: string;
  /** Optional operational notes (e.g., throttling or non-prod headers). */
  readonly notes?: string;
}

export interface CompiledGatewayRoute extends GatewayRouteDefinition {
  readonly segments: readonly string[];
  readonly paramNames: readonly string[];
  readonly upstreamSegments: readonly string[];
}

export interface MatchedGatewayRoute {
  readonly route: GatewayRouteDefinition;
  readonly upstreamPathname: string;
  readonly params: Record<string, string>;
}

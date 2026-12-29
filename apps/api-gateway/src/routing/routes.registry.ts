import type { GatewayRouteDefinition, GatewayServiceId } from './route.types.js';

type RouteInput = {
  method: GatewayRouteDefinition['method'];
  path: string;
  controller: string;
  authMode: GatewayRouteDefinition['authMode'];
  authorization: string;
  summary: string;
  notes?: string;
};

function defineServiceRoutes(
  service: GatewayServiceId,
  routes: readonly RouteInput[],
): GatewayRouteDefinition[] {
  return routes.map((route) => {
    const normalizedPath = route.path.startsWith('/') ? route.path : `/${route.path}`;
    return {
      service,
      method: route.method,
      gatewayPath: `/api/v1/${service}${normalizedPath}`,
      upstreamPath: `/api/v1${normalizedPath}`,
      sourceController: route.controller,
      authMode: route.authMode,
      authorization: route.authorization,
      summary: route.summary,
      ...(route.notes ? { notes: route.notes } : {}),
    };
  });
}

/**
 * Exhaustive allowlist of all externally routable business API endpoints across the
 * five Event SaaS microservices, derived directly from the microservice controllers.
 *
 * Excluded intentionally (never exposed through the API Gateway):
 * - 5 microservice /health endpoints
 * - 5 internal service-to-service endpoints guarded by InternalServiceKeyGuard
 * - Downstream Swagger /docs endpoints
 *
 * Total: 81 externally routable routes
 * - identity: 19
 * - event-management: 37
 * - ticketing: 7
 * - audience: 14
 * - notification: 4
 */
export const ROUTE_REGISTRY: readonly GatewayRouteDefinition[] = Object.freeze([
  // ---------------------------------------------------------------------------
  // Identity & Tenant Service (19 external routes)
  // ---------------------------------------------------------------------------
  ...defineServiceRoutes('identity', [
    {
      method: 'POST',
      path: '/auth/register',
      controller: 'AuthController',
      authMode: 'PUBLIC',
      authorization: 'Public (@Public); throttled via ThrottlerGuard (auth)',
      summary: 'Register a new user account',
      notes: 'Throttled at identity-service',
    },
    {
      method: 'POST',
      path: '/auth/login',
      controller: 'AuthController',
      authMode: 'PUBLIC',
      authorization: 'Public (@Public); throttled via ThrottlerGuard (auth)',
      summary: 'Authenticate and issue JWT access token',
      notes: 'Throttled at identity-service',
    },
    {
      method: 'GET',
      path: '/auth/me',
      controller: 'AuthController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies live user status in DB)',
      summary: 'Retrieve current authenticated user profile',
    },
    {
      method: 'GET',
      path: '/plans',
      controller: 'PlansController',
      authMode: 'PUBLIC',
      authorization: 'Public (@Public)',
      summary: 'List active public subscription plans',
    },
    {
      method: 'GET',
      path: '/admin/plans',
      controller: 'AdminPlansController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'List all subscription plans',
    },
    {
      method: 'POST',
      path: '/admin/plans',
      controller: 'AdminPlansController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Create a subscription plan',
    },
    {
      method: 'PATCH',
      path: '/admin/plans/:planId',
      controller: 'AdminPlansController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Update a subscription plan',
    },
    {
      method: 'GET',
      path: '/admin/tenants',
      controller: 'AdminTenantsController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'List all tenants',
    },
    {
      method: 'PATCH',
      path: '/admin/tenants/:tenantId/status',
      controller: 'AdminTenantsController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Update tenant status',
    },
    {
      method: 'PATCH',
      path: '/admin/users/:userId/status',
      controller: 'AdminUsersController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Update user account status',
    },
    {
      method: 'POST',
      path: '/tenants',
      controller: 'TenantsController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard',
      summary: 'Create a new tenant organization',
    },
    // Static route registered before dynamic /tenants/:tenantId
    {
      method: 'GET',
      path: '/tenants/mine',
      controller: 'TenantsController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard',
      summary: 'List tenants accessible to current user',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId',
      controller: 'TenantsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard (OWNER, MANAGER)',
      summary: 'Retrieve tenant details',
    },
    {
      method: 'PATCH',
      path: '/tenants/:tenantId',
      controller: 'TenantsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard (OWNER)',
      summary: 'Update tenant details',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/subscription',
      controller: 'SubscriptionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard (OWNER, MANAGER)',
      summary: 'Retrieve active tenant subscription',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/subscriptions',
      controller: 'SubscriptionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard (OWNER)',
      summary: 'Subscribe tenant to a plan',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/members',
      controller: 'TenantMembersController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard (OWNER, MANAGER)',
      summary: 'List tenant members',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/manager',
      controller: 'TenantMembersController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard (OWNER)',
      summary: 'Assign a manager to a tenant',
    },
    {
      method: 'DELETE',
      path: '/tenants/:tenantId/manager/:userId',
      controller: 'TenantMembersController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard (OWNER)',
      summary: 'Remove a manager from a tenant',
    },
  ]),

  // ---------------------------------------------------------------------------
  // Event Management Service (37 external routes)
  // ---------------------------------------------------------------------------
  ...defineServiceRoutes('event-management', [
    {
      method: 'GET',
      path: '/public/events',
      controller: 'PublicEventsController',
      authMode: 'PUBLIC',
      authorization: 'Public (@Public on controller)',
      summary: 'List published public events',
    },
    {
      method: 'GET',
      path: '/public/events/:eventId',
      controller: 'PublicEventsController',
      authMode: 'PUBLIC',
      authorization: 'Public (@Public on controller)',
      summary: 'Get published public event details',
    },
    {
      method: 'GET',
      path: '/public/events/:eventId/sessions',
      controller: 'PublicEventsController',
      authMode: 'PUBLIC',
      authorization: 'Public (@Public on controller)',
      summary: 'List public sessions for a published event',
    },
    // IMPORTANT: VenueCatalogController is NOT marked @Public() — protected by global JwtAuthGuard.
    {
      method: 'GET',
      path: '/venues/catalog',
      controller: 'VenueCatalogController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (NOT public)',
      summary: 'Browse active system-managed catalog venues',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/events',
      controller: 'EventsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List events owned by the tenant',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/events',
      controller: 'EventsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Create a new DRAFT event',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/events/:eventId',
      controller: 'EventsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Retrieve a tenant-owned event by ID',
    },
    {
      method: 'PATCH',
      path: '/tenants/:tenantId/events/:eventId',
      controller: 'EventsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Edit a DRAFT event',
    },
    {
      method: 'DELETE',
      path: '/tenants/:tenantId/events/:eventId',
      controller: 'EventsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Delete a DRAFT event with no sessions',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/events/:eventId/publish',
      controller: 'EventsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Publish a DRAFT event',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/events/:eventId/cancel',
      controller: 'EventsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Cancel remaining SCHEDULED sessions of an event',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/events/:eventId/complete',
      controller: 'EventsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Complete a PUBLISHED event',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/events/:eventId/sessions',
      controller: 'SessionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List sessions for a tenant event',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/events/:eventId/sessions',
      controller: 'SessionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Create a session for a tenant event',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/sessions/:sessionId',
      controller: 'SessionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Retrieve a tenant session by ID',
    },
    {
      method: 'PATCH',
      path: '/tenants/:tenantId/sessions/:sessionId',
      controller: 'SessionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Update a tenant session',
    },
    {
      method: 'DELETE',
      path: '/tenants/:tenantId/sessions/:sessionId',
      controller: 'SessionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Delete a tenant session',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/sessions/:sessionId/cancel',
      controller: 'SessionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Cancel a tenant session',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/sessions/:sessionId/complete',
      controller: 'SessionsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Complete a tenant session',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/time-slots',
      controller: 'TenantTimeSlotsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List active predefined time slots',
    },
    {
      method: 'GET',
      path: '/admin/time-slots',
      controller: 'AdminTimeSlotsController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'List all predefined system time slots',
    },
    {
      method: 'POST',
      path: '/admin/time-slots',
      controller: 'AdminTimeSlotsController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Create a predefined time slot',
    },
    {
      method: 'PATCH',
      path: '/admin/time-slots/:timeSlotId',
      controller: 'AdminTimeSlotsController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Update a predefined time slot',
    },
    {
      method: 'POST',
      path: '/admin/time-slots/:timeSlotId/deactivate',
      controller: 'AdminTimeSlotsController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Deactivate a predefined time slot',
    },
    {
      method: 'DELETE',
      path: '/admin/time-slots/:timeSlotId',
      controller: 'AdminTimeSlotsController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Delete an unreferenced time slot',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/venues',
      controller: 'TenantVenuesController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List custom venues owned by the tenant',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/venues',
      controller: 'TenantVenuesController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Create a custom tenant venue',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/venues/:venueId',
      controller: 'TenantVenuesController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Retrieve a tenant-owned or active catalog venue',
    },
    {
      method: 'PATCH',
      path: '/tenants/:tenantId/venues/:venueId',
      controller: 'TenantVenuesController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Update or archive a tenant-owned venue',
    },
    {
      method: 'PUT',
      path: '/tenants/:tenantId/venues/:venueId/seats',
      controller: 'TenantVenuesController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Replace seat layout of a tenant-owned venue',
    },
    {
      method: 'DELETE',
      path: '/tenants/:tenantId/venues/:venueId',
      controller: 'TenantVenuesController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Delete an unreferenced tenant-owned venue',
    },
    {
      method: 'GET',
      path: '/admin/venue-catalog',
      controller: 'AdminVenueCatalogController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'List all system catalog venues',
    },
    {
      method: 'POST',
      path: '/admin/venue-catalog',
      controller: 'AdminVenueCatalogController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Create a system catalog venue',
    },
    {
      method: 'PATCH',
      path: '/admin/venue-catalog/:venueId',
      controller: 'AdminVenueCatalogController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Update a system catalog venue',
    },
    {
      method: 'PUT',
      path: '/admin/venue-catalog/:venueId/seats',
      controller: 'AdminVenueCatalogController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Replace seat layout of a system catalog venue',
    },
    {
      method: 'POST',
      path: '/admin/venue-catalog/:venueId/archive',
      controller: 'AdminVenueCatalogController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Archive a system catalog venue',
    },
    {
      method: 'DELETE',
      path: '/admin/venue-catalog/:venueId',
      controller: 'AdminVenueCatalogController',
      authMode: 'JWT_PLATFORM_ADMIN',
      authorization: 'JwtAuthGuard + SystemRolesGuard (PLATFORM_ADMIN)',
      summary: 'Delete an unreferenced system catalog venue',
    },
  ]),

  // ---------------------------------------------------------------------------
  // Ticketing Service (7 external routes)
  // ---------------------------------------------------------------------------
  ...defineServiceRoutes('ticketing', [
    {
      method: 'GET',
      path: '/public/sessions/:sessionId/seats',
      controller: 'PublicSessionSeatsController',
      authMode: 'PUBLIC',
      authorization: 'Public (@Public on controller)',
      summary: 'List public seat availability for a session',
    },
    {
      method: 'POST',
      path: '/orders',
      controller: 'OrdersController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'Reserve seats and create a pending order',
    },
    {
      method: 'GET',
      path: '/orders/:orderId',
      controller: 'OrdersController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'Retrieve an order by ID',
    },
    {
      method: 'GET',
      path: '/me/orders',
      controller: 'OrdersController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'List orders belonging to current authenticated user',
    },
    {
      method: 'POST',
      path: '/orders/:orderId/pay',
      controller: 'PaymentsController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'Pay for a pending order',
      notes: 'Forwards x-mock-payment-outcome unchanged to ticketing-service (non-prod only)',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/orders',
      controller: 'TenantSalesController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List orders for a tenant',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/sessions/:sessionId/sales-summary',
      controller: 'TenantSalesController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Retrieve sales summary for a tenant session',
    },
  ]),

  // ---------------------------------------------------------------------------
  // Audience & Marketing Service (14 external routes)
  // ---------------------------------------------------------------------------
  ...defineServiceRoutes('audience', [
    {
      method: 'GET',
      path: '/tenants/:tenantId/campaigns',
      controller: 'CampaignsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List tenant campaigns (paginated)',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/campaigns',
      controller: 'CampaignsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Start a campaign for a tenant segment',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/campaigns/:campaignId',
      controller: 'CampaignsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Get campaign details and aggregate delivery status',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/campaigns/:campaignId/recipients',
      controller: 'CampaignsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List paginated campaign recipients and delivery state',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/audience/customers',
      controller: 'CustomersController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List tenant audience customer profiles',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/audience/customers/:userId',
      controller: 'CustomersController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Get tenant audience customer profile',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/audience/customers/:userId/purchases',
      controller: 'CustomersController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List purchase history for a tenant customer',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/segments',
      controller: 'SegmentsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List tenant customer segments',
    },
    {
      method: 'POST',
      path: '/tenants/:tenantId/segments',
      controller: 'SegmentsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Create a customer segment',
    },
    {
      method: 'PATCH',
      path: '/tenants/:tenantId/segments/:segmentId',
      controller: 'SegmentsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Update a customer segment',
    },
    {
      method: 'DELETE',
      path: '/tenants/:tenantId/segments/:segmentId',
      controller: 'SegmentsController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'Delete a customer segment (204 No Content)',
    },
    {
      method: 'POST',
      path: '/sessions/:sessionId/waitlist',
      controller: 'WaitlistController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'Register authenticated customer interest on a sold-out session waitlist',
    },
    {
      method: 'DELETE',
      path: '/sessions/:sessionId/waitlist',
      controller: 'WaitlistController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'Cancel authenticated customer waitlist interest for a session',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/sessions/:sessionId/waitlist',
      controller: 'TenantWaitlistController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard (OWNER, MANAGER)',
      summary: 'Get active waitlist count and interested customer list',
    },
  ]),

  // ---------------------------------------------------------------------------
  // Notification Service (4 external routes)
  // ---------------------------------------------------------------------------
  ...defineServiceRoutes('notification', [
    {
      method: 'GET',
      path: '/notifications',
      controller: 'NotificationsController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'List in-app notifications for current user',
    },
    // Static route registered before dynamic /notifications/:notificationId/read
    {
      method: 'GET',
      path: '/notifications/unread',
      controller: 'NotificationsController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'List unread in-app notifications for current user',
    },
    {
      method: 'PATCH',
      path: '/notifications/:notificationId/read',
      controller: 'NotificationsController',
      authMode: 'JWT',
      authorization: 'Global JwtAuthGuard (verifies via Identity)',
      summary: 'Mark a notification as read',
    },
    {
      method: 'GET',
      path: '/tenants/:tenantId/campaigns/:campaignId/recipients/:recipientUserId/delivery-attempts',
      controller: 'OrganizerDeliveryHistoryController',
      authMode: 'JWT_TENANT',
      authorization: 'JwtAuthGuard + TenantAccessGuard',
      summary: 'List delivery attempts for a campaign recipient',
    },
  ]),
]);

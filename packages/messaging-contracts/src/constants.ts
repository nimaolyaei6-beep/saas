export const SAAS_EVENTS_EXCHANGE = 'saas.events' as const;
export const SAAS_EVENTS_EXCHANGE_TYPE = 'topic' as const;

export const SERVICE_NAMES = {
  IDENTITY: 'identity-service',
  EVENT_MANAGEMENT: 'event-management-service',
  TICKETING: 'ticketing-service',
  AUDIENCE: 'audience-service',
  NOTIFICATION: 'notification-service',
} as const;

export type ServiceName = (typeof SERVICE_NAMES)[keyof typeof SERVICE_NAMES];

export const ROUTING_KEYS = {
  ORDER_PAID_V1: 'ticketing.order.paid.v1',
  CAMPAIGN_MESSAGE_REQUESTED_V1: 'audience.campaign.message-requested.v1',
  CAMPAIGN_DELIVERY_RESULT_V1: 'notification.campaign.delivery-result.v1',
} as const;

export type RoutingKey = (typeof ROUTING_KEYS)[keyof typeof ROUTING_KEYS];

export const MESSAGE_TYPES = {
  ORDER_PAID: 'OrderPaid',
  CAMPAIGN_MESSAGE_REQUESTED: 'CampaignMessageRequested',
  CAMPAIGN_DELIVERY_RESULT: 'CampaignDeliveryResult',
} as const;

export type MessageType = (typeof MESSAGE_TYPES)[keyof typeof MESSAGE_TYPES];

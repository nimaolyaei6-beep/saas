import {
  CAMPAIGN_DELIVERY_RESULT_CONTRACT,
  CAMPAIGN_MESSAGE_REQUESTED_CONTRACT,
  ORDER_PAID_CONTRACT,
  ROUTING_KEYS,
  SAAS_EVENTS_EXCHANGE,
  campaignDeliveryResultMessageSchema,
  campaignMessageRequestedMessageSchema,
  orderPaidMessageSchema,
} from '@event-saas/messaging-contracts';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const MSG_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const EVENT_ID = '66666666-6666-4666-8666-666666666666';
const CAMPAIGN_ID = '77777777-7777-4777-8777-777777777777';

describe('@event-saas/messaging-contracts', () => {
  it('defines exact exchange and routing key constants', () => {
    expect(SAAS_EVENTS_EXCHANGE).toBe('saas.events');
    expect(ROUTING_KEYS.ORDER_PAID_V1).toBe('ticketing.order.paid.v1');
    expect(ROUTING_KEYS.CAMPAIGN_MESSAGE_REQUESTED_V1).toBe(
      'audience.campaign.message-requested.v1',
    );
    expect(ROUTING_KEYS.CAMPAIGN_DELIVERY_RESULT_V1).toBe(
      'notification.campaign.delivery-result.v1',
    );
    expect(ORDER_PAID_CONTRACT.routingKey).toBe(ROUTING_KEYS.ORDER_PAID_V1);
    expect(CAMPAIGN_MESSAGE_REQUESTED_CONTRACT.routingKey).toBe(
      ROUTING_KEYS.CAMPAIGN_MESSAGE_REQUESTED_V1,
    );
    expect(CAMPAIGN_DELIVERY_RESULT_CONTRACT.routingKey).toBe(
      ROUTING_KEYS.CAMPAIGN_DELIVERY_RESULT_V1,
    );
  });

  it('validates OrderPaid and rejects duplicate tenantId inside data', () => {
    const valid = {
      messageId: MSG_ID,
      messageType: 'OrderPaid',
      version: 1,
      occurredAt: '2026-12-23T12:00:00Z',
      producer: 'ticketing-service',
      tenantId: TENANT_ID,
      data: {
        orderId: ORDER_ID,
        userId: USER_ID,
        sessionId: SESSION_ID,
        eventId: EVENT_ID,
        eventTitle: 'Tehran Music Festival',
        eventCategory: 'Concert',
        amount: '500000',
        paidAt: '2026-12-23T11:59:50Z',
      },
    };
    expect(orderPaidMessageSchema.safeParse(valid).success).toBe(true);
    expect(
      orderPaidMessageSchema.safeParse({
        ...valid,
        data: { ...valid.data, amount: '0' },
      }).success,
    ).toBe(true);
    expect(
      orderPaidMessageSchema.safeParse({
        ...valid,
        data: { ...valid.data, amount: '9223372036854775807' },
      }).success,
    ).toBe(true);

    expect(
      orderPaidMessageSchema.safeParse({
        ...valid,
        data: { ...valid.data, amount: 500000 },
      }).success,
    ).toBe(false);
    expect(
      orderPaidMessageSchema.safeParse({
        ...valid,
        data: { ...valid.data, amount: '-100' },
      }).success,
    ).toBe(false);
    expect(
      orderPaidMessageSchema.safeParse({
        ...valid,
        data: { ...valid.data, amount: '100.50' },
      }).success,
    ).toBe(false);
    expect(
      orderPaidMessageSchema.safeParse({
        ...valid,
        data: { ...valid.data, amount: '' },
      }).success,
    ).toBe(false);
    expect(
      orderPaidMessageSchema.safeParse({
        ...valid,
        data: { ...valid.data, amount: '9223372036854775808' },
      }).success,
    ).toBe(false);

    const withDuplicateTenantId = {
      ...valid,
      data: { ...valid.data, tenantId: TENANT_ID },
    };
    expect(orderPaidMessageSchema.safeParse(withDuplicateTenantId).success).toBe(false);
  });

  it('validates CampaignMessageRequested and rejects non-UTC timestamps', () => {
    const valid = {
      messageId: MSG_ID,
      messageType: 'CampaignMessageRequested',
      version: 1,
      occurredAt: '2026-12-23T12:00:00Z',
      producer: 'audience-service',
      tenantId: TENANT_ID,
      data: {
        campaignId: CAMPAIGN_ID,
        recipientUserId: USER_ID,
        channel: 'SMS',
        title: 'Event Reminder',
        message: 'Your event starts tomorrow.',
      },
    };
    expect(campaignMessageRequestedMessageSchema.safeParse(valid).success).toBe(true);

    const nonUtc = { ...valid, occurredAt: '2026-12-23T15:30:00+03:30' };
    expect(campaignMessageRequestedMessageSchema.safeParse(nonUtc).success).toBe(false);
  });

  it('validates CampaignDeliveryResult with optional errorMessage', () => {
    const valid = {
      messageId: MSG_ID,
      messageType: 'CampaignDeliveryResult',
      version: 1,
      occurredAt: '2026-12-23T12:05:00Z',
      producer: 'notification-service',
      tenantId: TENANT_ID,
      data: {
        campaignId: CAMPAIGN_ID,
        recipientUserId: USER_ID,
        status: 'FAILED',
        attemptedAt: '2026-12-23T12:04:55Z',
        errorMessage: 'SMS gateway timeout',
      },
    };
    expect(campaignDeliveryResultMessageSchema.safeParse(valid).success).toBe(true);
  });
});

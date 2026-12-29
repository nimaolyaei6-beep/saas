import { describe, expect, it } from '@jest/globals';
import {
  deriveCampaignDeliveryResultMessageId,
  deriveCampaignNotificationId,
  deriveDeliveryAttemptId,
  deriveOrderPaidNotificationId,
  generateUuidV5,
  NOTIFICATION_UUID_NAMESPACE,
} from '../../src/common/utils/uuidv5.util.js';

const DNS_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const URL_NAMESPACE = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER_1 = '33333333-3333-4333-8333-333333333333';
const ORDER_2 = '44444444-4444-4444-8444-444444444444';
const CAMPAIGN_1 = '55555555-5555-4555-8555-555555555555';
const CAMPAIGN_2 = '66666666-6666-4666-8666-666666666666';
const USER_1 = '77777777-7777-4777-8777-777777777777';
const USER_2 = '88888888-8888-4888-8888-888888888888';

describe('UUIDv5 deterministic ID derivation', () => {
  it('matches known RFC 4122 / RFC 9562 UUIDv5 test vectors', () => {
    // Standard RFC vector: DNS namespace + "python.org"
    expect(generateUuidV5('python.org', DNS_NAMESPACE)).toBe(
      '886313e1-3b8a-5372-9b90-0c9aee199e5d',
    );
    // Standard RFC vector: DNS namespace + "www.example.com"
    expect(generateUuidV5('www.example.com', DNS_NAMESPACE)).toBe(
      '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    );
    // Well-known URL namespace + "https://example.com/"
    const urlResult = generateUuidV5('https://example.com/', URL_NAMESPACE);
    expect(urlResult).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('uses the fixed approved Notification application namespace', () => {
    expect(NOTIFICATION_UUID_NAMESPACE).toBe(
      '86000293-8ba7-45b2-b2f6-0090edffd437',
    );
  });

  it('produces repeatable UUIDv5 OrderPaid notification IDs regardless of input UUID case', () => {
    const id1 = deriveOrderPaidNotificationId(TENANT_A, ORDER_1);
    const id2 = deriveOrderPaidNotificationId(
      TENANT_A.toUpperCase(),
      ORDER_1.toUpperCase(),
    );
    expect(id1).toBe(id2);
    expect(id1).toBe(
      generateUuidV5(
        `order-paid:v1:${TENANT_A}:${ORDER_1}`,
        NOTIFICATION_UUID_NAMESPACE,
      ),
    );
    expect(id1).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    expect(deriveOrderPaidNotificationId(TENANT_A, ORDER_2)).not.toBe(id1);
    expect(deriveOrderPaidNotificationId(TENANT_B, ORDER_1)).not.toBe(id1);
  });

  it('produces repeatable distinct Campaign notification IDs per tenant/campaign/recipient', () => {
    const base = deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1);
    expect(base).toBe(
      deriveCampaignNotificationId(
        TENANT_A.toUpperCase(),
        CAMPAIGN_1.toUpperCase(),
        USER_1.toUpperCase(),
      ),
    );
    expect(base).toBe(
      generateUuidV5(
        `campaign-notification:v1:${TENANT_A}:${CAMPAIGN_1}:${USER_1}`,
        NOTIFICATION_UUID_NAMESPACE,
      ),
    );

    expect(deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_2)).not.toBe(
      base,
    );
    expect(deriveCampaignNotificationId(TENANT_A, CAMPAIGN_2, USER_1)).not.toBe(
      base,
    );
    expect(deriveCampaignNotificationId(TENANT_B, CAMPAIGN_1, USER_1)).not.toBe(
      base,
    );
  });

  it('produces stable CampaignDeliveryResult messageIds distinct from campaign notification IDs', () => {
    const notifId = deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1);
    const resultMsgId1 = deriveCampaignDeliveryResultMessageId(
      TENANT_A,
      CAMPAIGN_1,
      USER_1,
    );
    const resultMsgId2 = deriveCampaignDeliveryResultMessageId(
      TENANT_A.toUpperCase(),
      CAMPAIGN_1,
      USER_1.toUpperCase(),
    );
    expect(resultMsgId1).toBe(resultMsgId2);
    expect(resultMsgId1).not.toBe(notifId);
    expect(resultMsgId1).toBe(
      generateUuidV5(
        `campaign-delivery-result:v1:${TENANT_A}:${CAMPAIGN_1}:${USER_1}`,
        NOTIFICATION_UUID_NAMESPACE,
      ),
    );
  });

  it('derives deterministic distinct delivery attempt IDs per attempt number', () => {
    const notifId = deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1);
    const a1 = deriveDeliveryAttemptId(notifId, 1);
    const a2 = deriveDeliveryAttemptId(notifId, 2);
    const a3 = deriveDeliveryAttemptId(notifId, 3);
    expect(a1).toBe(deriveDeliveryAttemptId(notifId, 1));
    expect(new Set([a1, a2, a3]).size).toBe(3);
    expect(() => deriveDeliveryAttemptId(notifId, 0)).toThrow();
  });

  it('rejects invalid namespace or UUID segments', () => {
    expect(() => generateUuidV5('test', 'not-a-uuid')).toThrow();
    expect(() => deriveOrderPaidNotificationId('bad-tenant', ORDER_1)).toThrow();
    expect(() =>
      deriveCampaignNotificationId(TENANT_A, 'bad-campaign', USER_1),
    ).toThrow();
  });
});

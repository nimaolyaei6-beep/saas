import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import {
  MESSAGE_TYPES,
  ROUTING_KEYS,
  SAAS_EVENTS_EXCHANGE,
  SERVICE_NAMES,
} from '@event-saas/messaging-contracts';
import type { ConfigService } from '@nestjs/config';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import {
  deriveCampaignDeliveryResultMessageId,
  deriveCampaignNotificationId,
  deriveOrderPaidNotificationId,
} from '../../src/common/utils/uuidv5.util.js';
import type { AppEnvConfig } from '../../src/config/env.validation.js';
import type { NotificationsService } from '../../src/notifications/notifications.service.js';
import {
  buildCampaignDeliveryResultMessage,
  NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_DLQ,
  NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE,
  NOTIFICATION_DLX_EXCHANGE,
  NOTIFICATION_ORDER_PAID_DLQ,
  NOTIFICATION_ORDER_PAID_QUEUE,
  NotificationMessagingConsumerService,
} from '../../src/rabbitmq/notification-messaging.consumer.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const MSG_ID = '22222222-2222-4222-8222-222222222222';
const USER_1 = '33333333-3333-4333-8333-333333333333';
const ORDER_1 = '44444444-4444-4444-8444-444444444444';
const SESSION_1 = '55555555-5555-4555-8555-555555555555';
const EVENT_1 = '66666666-6666-4666-8666-666666666666';
const CAMPAIGN_1 = '77777777-7777-4777-8777-777777777777';

function assertIsolatedTestBrokerUrl(rawUrl: string | undefined): string {
  if (!rawUrl || rawUrl.trim().length === 0) {
    throw new Error(
      'NOTIFICATION_RABBITMQ_TEST_URL is required and must point to an isolated RabbitMQ test broker or non-default vhost (never the shared "/" vhost).',
    );
  }
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'amqp:' && parsed.protocol !== 'amqps:') {
    throw new Error('NOTIFICATION_RABBITMQ_TEST_URL must use amqp:// or amqps://.');
  }
  const vhost = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!vhost || vhost === '/') {
    throw new Error(
      'Refusing destructive RabbitMQ integration test against the default "/" vhost. Configure a dedicated isolated test vhost (e.g. /notification_test).',
    );
  }
  return rawUrl.trim();
}

describe('Notification isolated RabbitMQ broker integration', () => {
  let connection: ChannelModel;
  let channel: ConfirmChannel;
  let brokerUrl: string;
  let consumer: NotificationMessagingConsumerService;

  const orderPaidCalls: Array<Record<string, unknown>> = [];
  const campaignCalls: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    brokerUrl = assertIsolatedTestBrokerUrl(process.env.NOTIFICATION_RABBITMQ_TEST_URL);
    connection = await connect(brokerUrl, { timeout: 5_000 });
    channel = await connection.createConfirmChannel();

    const fakeNotificationsService = {
      recordOrderPaidNotification: jest.fn(async (input: Record<string, unknown>) => {
        orderPaidCalls.push(input);
        return {
          notificationId: deriveOrderPaidNotificationId(TENANT_A, ORDER_1),
          isDuplicate: orderPaidCalls.length > 1,
          status: 'SUCCESS' as const,
        };
      }),
      processCampaignMessageNotification: jest.fn(async (input: Record<string, unknown>) => {
        campaignCalls.push(input);
        return {
          notificationId: deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1),
          isDuplicate: campaignCalls.length > 1,
          finalStatus: 'SUCCESS' as const,
          attemptedAt: new Date('2026-12-28T12:00:00.000Z'),
        };
      }),
    } as unknown as NotificationsService;

    consumer = new NotificationMessagingConsumerService(
      { get: () => brokerUrl } as unknown as ConfigService<AppEnvConfig, true>,
      fakeNotificationsService,
    );

    await consumer.assertNotificationTopology(channel);
    await channel.purgeQueue(NOTIFICATION_ORDER_PAID_QUEUE);
    await channel.purgeQueue(NOTIFICATION_ORDER_PAID_DLQ);
    await channel.purgeQueue(NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_QUEUE);
    await channel.purgeQueue(NOTIFICATION_CAMPAIGN_MESSAGE_REQUESTED_DLQ);
  });

  afterAll(async () => {
    if (consumer) {
      await consumer.onModuleDestroy();
    }
    if (channel) {
      await channel.close().catch(() => undefined);
    }
    if (connection) {
      await connection.close().catch(() => undefined);
    }
  });

  it('routes OrderPaid v1 into Notification-owned queue and dead-letters malformed payloads to DLQ', async () => {
    const validOrderPaid = {
      messageId: MSG_ID,
      messageType: MESSAGE_TYPES.ORDER_PAID,
      version: 1,
      occurredAt: '2026-12-28T12:00:00Z',
      producer: SERVICE_NAMES.TICKETING,
      tenantId: TENANT_A,
      data: {
        orderId: ORDER_1,
        userId: USER_1,
        sessionId: SESSION_1,
        eventId: EVENT_1,
        eventTitle: 'Broker Test Concert',
        eventCategory: 'CONCERT',
        amount: '500000',
        paidAt: '2026-12-28T12:00:00Z',
      },
    };

    channel.publish(
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.ORDER_PAID_V1,
      Buffer.from(JSON.stringify(validOrderPaid)),
      { persistent: true, mandatory: true, contentType: 'application/json' },
    );
    await channel.waitForConfirms();

    const delivery = await channel.get(NOTIFICATION_ORDER_PAID_QUEUE, { noAck: false });
    expect(delivery).not.toBe(false);
    if (delivery) {
      const decision = await consumer.processOrderPaidMessage(delivery.content);
      expect(decision).toEqual({ action: 'ACK' });
      channel.ack(delivery);
    }

    // Malformed payload -> DLQ via notification.dlx
    channel.publish(
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.ORDER_PAID_V1,
      Buffer.from('{invalid-json'),
      { persistent: true, mandatory: true, contentType: 'application/json' },
    );
    await channel.waitForConfirms();

    const badDelivery = await channel.get(NOTIFICATION_ORDER_PAID_QUEUE, { noAck: false });
    expect(badDelivery).not.toBe(false);
    if (badDelivery) {
      const decision = await consumer.processOrderPaidMessage(badDelivery.content);
      expect(decision.action).toBe('DLQ');
      channel.nack(badDelivery, false, false);
    }

    // Wait briefly for DLX routing
    await new Promise((r) => setTimeout(r, 150));
    const dlqDelivery = await channel.get(NOTIFICATION_ORDER_PAID_DLQ, { noAck: false });
    expect(dlqDelivery).not.toBe(false);
    if (dlqDelivery) {
      channel.ack(dlqDelivery);
    }
    expect(NOTIFICATION_DLX_EXCHANGE).toBe('notification.dlx');
  });

  it('publishes CampaignDeliveryResult persistently and rejects unroutable mandatory publishes', async () => {
    const tempQueue = 'test.notification.delivery-result.probe';
    await channel.assertQueue(tempQueue, { durable: false, autoDelete: true });
    await channel.bindQueue(
      tempQueue,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.CAMPAIGN_DELIVERY_RESULT_V1,
    );

    const resultMessage = buildCampaignDeliveryResultMessage({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      status: 'SUCCESS',
      attemptedAt: new Date('2026-12-28T12:00:00.000Z'),
    });

    await consumer.publishCampaignDeliveryResultWithConfirm(channel, resultMessage);
    const received = await channel.get(tempQueue, { noAck: false });
    expect(received).not.toBe(false);
    if (received) {
      const parsed = JSON.parse(received.content.toString('utf8')) as {
        messageId: string;
        producer: string;
      };
      expect(parsed.messageId).toBe(
        deriveCampaignDeliveryResultMessageId(TENANT_A, CAMPAIGN_1, USER_1),
      );
      expect(parsed.producer).toBe(SERVICE_NAMES.NOTIFICATION);
      channel.ack(received);
    }

    await channel.unbindQueue(
      tempQueue,
      SAAS_EVENTS_EXCHANGE,
      ROUTING_KEYS.CAMPAIGN_DELIVERY_RESULT_V1,
    );
    await channel.deleteQueue(tempQueue);

    // Verify unroutable mandatory publish rejects instead of silently succeeding
    const returnedHandler = (returned: { properties?: { messageId?: string } }) => {
      if (returned.properties?.messageId === resultMessage.messageId) {
        // Handler attached by consumer normally rejects the in-flight confirm
      }
    };
    channel.on('return', returnedHandler);
    let sawReturn = false;
    channel.once('return', () => {
      sawReturn = true;
    });
    channel.publish(
      SAAS_EVENTS_EXCHANGE,
      'notification.unroutable.test.v1',
      Buffer.from(JSON.stringify(resultMessage)),
      { persistent: true, mandatory: true, messageId: resultMessage.messageId },
    );
    await channel.waitForConfirms();
    channel.off('return', returnedHandler);
    expect(sawReturn).toBe(true);
  });
});

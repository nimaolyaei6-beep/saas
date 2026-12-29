import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import type pg from 'pg';
import {
  DeliveryAttemptStatus,
  NotificationChannel,
  NotificationStatus,
} from '../../generated/prisma/client.js';
import {
  deriveCampaignNotificationId,
  deriveOrderPaidNotificationId,
} from '../../src/common/utils/uuidv5.util.js';
import type {
  AppEnvConfig,
  SmsMockSimulationMode,
} from '../../src/config/env.validation.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { NotificationIntegrityConflictError } from '../../src/notifications/notification-content.util.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { SmsMockAdapter } from '../../src/notifications/sms-mock.adapter.js';
import {
  createNotificationTestPrismaClient,
  resetNotificationDatabase,
} from '../helpers/test-db.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER_1 = '33333333-3333-4333-8333-333333333333';
const CAMPAIGN_1 = '55555555-5555-4555-8555-555555555555';
const USER_1 = '77777777-7777-4777-8777-777777777777';
const USER_2 = '88888888-8888-4888-8888-888888888888';

function createSmsAdapter(mode: SmsMockSimulationMode): SmsMockAdapter {
  return new SmsMockAdapter({
    get: () => mode,
  } as unknown as ConfigService<AppEnvConfig, true>);
}

describe('Notification PostgreSQL integration (notification_db_test)', () => {
  let prisma: ReturnType<typeof createNotificationTestPrismaClient>['prisma'];
  let pool: pg.Pool;

  beforeAll(async () => {
    const client = createNotificationTestPrismaClient();
    prisma = client.prisma;
    pool = client.pool;
    await prisma.$connect();
  });

  beforeEach(async () => {
    await resetNotificationDatabase(prisma);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
    if (pool) {
      await pool.end();
    }
  });

  it('creates exactly two application tables (notifications and delivery_attempts)', async () => {
    const tables = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_type = 'BASE TABLE'
         AND table_name <> '_prisma_migrations'
       ORDER BY table_name ASC`,
    );
    expect(tables.map((t) => t.table_name)).toEqual([
      'delivery_attempts',
      'notifications',
    ]);
  });

  it('enforces concurrent OrderPaid idempotency and preserves amount string', async () => {
    const service = new NotificationsService(
      prisma as unknown as PrismaService,
      createSmsAdapter('SUCCESS'),
    );

    const payload = {
      tenantId: TENANT_A,
      orderId: ORDER_1,
      userId: USER_1,
      eventTitle: 'Tehran Philharmonic',
      amount: '9223372036854775807',
      paidAt: '2026-12-28T12:00:00Z',
    };

    const results = await Promise.all([
      service.recordOrderPaidNotification(payload),
      service.recordOrderPaidNotification(payload),
      service.recordOrderPaidNotification(payload),
    ]);

    const notifId = deriveOrderPaidNotificationId(TENANT_A, ORDER_1);
    expect(results.every((r) => r.notificationId === notifId)).toBe(true);
    expect(await prisma.notification.count()).toBe(1);
    expect(await prisma.deliveryAttempt.count()).toBe(1);

    const saved = await prisma.notification.findUniqueOrThrow({
      where: { id: notifId },
    });
    expect(saved.status).toBe(NotificationStatus.SUCCESS);
    expect(saved.channel).toBe(NotificationChannel.IN_APP);
    expect(saved.readAt).toBeNull();
    expect(saved.message).toContain('9223372036854775807');

    // Conflicting duplicate must fail without mutating stored record
    await expect(
      service.recordOrderPaidNotification({ ...payload, userId: USER_2 }),
    ).rejects.toThrow(NotificationIntegrityConflictError);
  });

  it('retains multiple delivery attempts for SMS_MOCK modes and recovers duplicates safely', async () => {
    const retryThenSuccess = new NotificationsService(
      prisma as unknown as PrismaService,
      createSmsAdapter('FAIL_FIRST_TWO_THEN_SUCCESS'),
    );

    const cmd = {
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      channel: 'SMS_MOCK',
      title: 'Gate Open',
      message: 'Gate B opens at 18:30',
    };

    const [r1, r2] = await Promise.all([
      retryThenSuccess.processCampaignMessageNotification(cmd),
      retryThenSuccess.processCampaignMessageNotification(cmd),
    ]);

    expect(r1.finalStatus).toBe('SUCCESS');
    expect(r2.finalStatus).toBe('SUCCESS');
    expect(r1.attemptedAt.toISOString()).toBe(r2.attemptedAt.toISOString());
    expect(await prisma.notification.count()).toBe(1);
    expect(await prisma.deliveryAttempt.count()).toBe(3);

    const history = await retryThenSuccess.getCampaignRecipientDeliveryHistory(
      TENANT_A,
      CAMPAIGN_1,
      USER_1,
    );
    expect(history.notificationId).toBe(
      deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1),
    );
    expect(history.status).toBe(NotificationStatus.SUCCESS);
    expect(history.readAt).toBeNull();
    expect(history.attempts.map((a) => a.status)).toEqual([
      DeliveryAttemptStatus.FAILED,
      DeliveryAttemptStatus.FAILED,
      DeliveryAttemptStatus.SUCCESS,
    ]);

    // Wrong tenant cannot see history
    await expect(
      retryThenSuccess.getCampaignRecipientDeliveryHistory(
        TENANT_B,
        CAMPAIGN_1,
        USER_1,
      ),
    ).rejects.toThrow();

    // FAIL_ALWAYS persists 3 FAILED attempts and FAILED status
    const failAlways = new NotificationsService(
      prisma as unknown as PrismaService,
      createSmsAdapter('FAIL_ALWAYS'),
    );
    const failedOutcome = await failAlways.processCampaignMessageNotification({
      ...cmd,
      recipientUserId: USER_2,
    });
    expect(failedOutcome.finalStatus).toBe('FAILED');
    const failedNotif = await prisma.notification.findUniqueOrThrow({
      where: {
        id: deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_2),
      },
      include: { deliveryAttempts: true },
    });
    expect(failedNotif.status).toBe(NotificationStatus.FAILED);
    expect(failedNotif.deliveryAttempts).toHaveLength(3);
    expect(failedNotif.readAt).toBeNull();
  });

  it('enforces In-App read state, preserves read_at, and blocks SMS_MOCK read_at at DB level', async () => {
    const service = new NotificationsService(
      prisma as unknown as PrismaService,
      createSmsAdapter('SUCCESS'),
    );

    const inApp = await service.processCampaignMessageNotification({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      channel: 'IN_APP',
      title: 'Welcome',
      message: 'Thanks for joining!',
    });

    const sms = await service.processCampaignMessageNotification({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_2,
      channel: 'SMS_MOCK',
      title: 'SMS Alert',
      message: 'Mock SMS body',
    });

    const read1 = await service.markNotificationAsRead(USER_1, inApp.notificationId);
    expect(read1.readAt).not.toBeNull();

    const read2 = await service.markNotificationAsRead(USER_1, inApp.notificationId);
    expect(read2.readAt).toBe(read1.readAt);

    // Check constraint prevents setting read_at on SMS_MOCK directly in PostgreSQL
    await expect(
      prisma.$executeRaw`
        UPDATE "notifications" SET "read_at" = NOW() WHERE "id" = ${sms.notificationId}::uuid
      `,
    ).rejects.toThrow();

    // Unread list for USER_2 must exclude SMS_MOCK
    const u2Unread = await service.listUnreadUserNotifications(USER_2, 1, 20);
    expect(u2Unread.items).toHaveLength(0);
  });
});

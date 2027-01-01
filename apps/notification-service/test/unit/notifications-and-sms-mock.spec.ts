import { describe, expect, it, jest } from '@jest/globals';
import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeliveryAttemptStatus,
  NotificationChannel,
  NotificationStatus,
  type DeliveryAttempt,
  type Notification,
} from '../../generated/prisma/client.js';
import { AppException } from '../../src/common/exceptions/app.exception.js';
import {
  deriveCampaignNotificationId,
  deriveOrderPaidNotificationId,
} from '../../src/common/utils/uuidv5.util.js';
import type {
  AppEnvConfig,
  SmsMockSimulationMode,
} from '../../src/config/env.validation.js';
import {
  buildOrderPaidNotificationContent,
  formatExactIntegerWithSeparators,
  formatTimestampInTehranDisplay,
  NotificationIntegrityConflictError,
  NotificationRecoveryAnomalyError,
  UnsupportedNotificationChannelError,
} from '../../src/notifications/notification-content.util.js';
import { NotificationsController } from '../../src/notifications/notifications.controller.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { OrganizerDeliveryHistoryController } from '../../src/notifications/organizer-delivery-history.controller.js';
import {
  runSmsMockSimulation,
  SmsMockAdapter,
} from '../../src/notifications/sms-mock.adapter.js';
import type { PrismaService } from '../../src/database/prisma.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER_1 = '33333333-3333-4333-8333-333333333333';
const CAMPAIGN_1 = '55555555-5555-4555-8555-555555555555';
const USER_1 = '77777777-7777-4777-8777-777777777777';
const USER_2 = '88888888-8888-4888-8888-888888888888';

/**
 * In-memory atomic store simulating PostgreSQL INSERT ... ON CONFLICT DO NOTHING
 * and transactions for unit-testing concurrency, idempotency, and REST isolation.
 */
function createFakeNotificationDb() {
  const notifications = new Map<string, Notification>();
  const attempts = new Map<string, DeliveryAttempt>();
  let mutex: Promise<void> = Promise.resolve();

  const tx = {
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      // Matches our INSERT INTO "notifications" (...) VALUES (id, tenantId, recipientUserId, title, message, channel, status, createdAt, NULL)
      const [id, tenantId, recipientUserId, title, message, channelOrStatus] = values;
      const key = String(id);
      if (notifications.has(key)) {
        return [];
      }
      const isCampaign = values.length === 7;
      const record: Notification = {
        id: key,
        tenantId: tenantId === null ? null : String(tenantId),
        recipientUserId: String(recipientUserId),
        title: String(title),
        message: String(message),
        channel: isCampaign
          ? (String(channelOrStatus) as NotificationChannel)
          : NotificationChannel.IN_APP,
        status: isCampaign
          ? NotificationStatus.PENDING
          : NotificationStatus.SUCCESS,
        createdAt: isCampaign ? (values[6] as Date) : (values[5] as Date),
        readAt: null,
      };
      notifications.set(key, record);
      return [{ id: key }];
    },
    notification: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        notifications.get(where.id) ? { ...notifications.get(where.id)! } : null,
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<Notification>;
      }) => {
        const existing = notifications.get(where.id);
        if (!existing) throw new Error('Notification not found');
        const updated = { ...existing, ...data };
        notifications.set(where.id, updated);
        return { ...updated };
      },
    },
    deliveryAttempt: {
      create: async ({ data }: { data: DeliveryAttempt }) => {
        if (attempts.has(data.id)) {
          throw new Error(`Duplicate attempt ID ${data.id}`);
        }
        attempts.set(data.id, { ...data });
        return { ...data };
      },
      findMany: async ({ where }: { where: { notificationId: string } }) =>
        [...attempts.values()]
          .filter((a) => a.notificationId === where.notificationId)
          .sort(
            (a, b) =>
              a.attemptedAt.getTime() - b.attemptedAt.getTime() ||
              a.id.localeCompare(b.id),
          ),
    },
  };

  const prisma = {
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
      // Serialize transactions like PostgreSQL row-level conflict locking
      let release!: () => void;
      const next = new Promise<void>((res) => {
        release = res;
      });
      const prev = mutex;
      mutex = prev.then(() => next);
      await prev;
      try {
        return await fn(tx);
      } finally {
        release();
      }
    },
    notification: {
      count: async ({
        where,
      }: {
        where: {
          recipientUserId: string;
          channel: NotificationChannel;
          status: NotificationStatus;
          readAt?: null;
        };
      }) =>
        [...notifications.values()].filter(
          (n) =>
            n.recipientUserId === where.recipientUserId &&
            n.channel === where.channel &&
            n.status === where.status &&
            (where.readAt === undefined || n.readAt === null),
        ).length,
      findMany: async ({
        where,
        skip,
        take,
      }: {
        where: {
          recipientUserId: string;
          channel: NotificationChannel;
          status: NotificationStatus;
          readAt?: null;
        };
        skip: number;
        take: number;
      }) =>
        [...notifications.values()]
          .filter(
            (n) =>
              n.recipientUserId === where.recipientUserId &&
              n.channel === where.channel &&
              n.status === where.status &&
              (where.readAt === undefined || n.readAt === null),
          )
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() ||
              b.id.localeCompare(a.id),
          )
          .slice(skip, skip + take),
      findFirst: async ({
        where,
      }: {
        where: Partial<Notification>;
      }) => {
        for (const n of notifications.values()) {
          if (where.id !== undefined && n.id !== where.id) continue;
          if (where.tenantId !== undefined && n.tenantId !== where.tenantId) continue;
          if (
            where.recipientUserId !== undefined &&
            n.recipientUserId !== where.recipientUserId
          )
            continue;
          if (where.channel !== undefined && n.channel !== where.channel) continue;
          if (where.status !== undefined && n.status !== where.status) continue;
          return { ...n };
        }
        return null;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id: string;
          recipientUserId: string;
          channel: NotificationChannel;
          status: NotificationStatus;
          readAt: null;
        };
        data: { readAt: Date };
      }) => {
        const existing = notifications.get(where.id);
        if (
          !existing ||
          existing.recipientUserId !== where.recipientUserId ||
          existing.channel !== where.channel ||
          existing.status !== where.status ||
          existing.readAt !== null
        ) {
          return { count: 0 };
        }
        notifications.set(where.id, { ...existing, readAt: data.readAt });
        return { count: 1 };
      },
    },
    deliveryAttempt: {
      findMany: async ({ where }: { where: { notificationId: string } }) =>
        [...attempts.values()]
          .filter((a) => a.notificationId === where.notificationId)
          .sort(
            (a, b) =>
              a.attemptedAt.getTime() - b.attemptedAt.getTime() ||
              a.id.localeCompare(b.id),
          ),
    },
  };

  return {
    prisma: prisma as unknown as PrismaService,
    notifications,
    attempts,
  };
}

function createSmsAdapter(mode: SmsMockSimulationMode): SmsMockAdapter {
  const config = {
    get: () => mode,
  } as unknown as ConfigService<AppEnvConfig, true>;
  return new SmsMockAdapter(config);
}

describe('buildOrderPaidNotificationContent', () => {
  it('preserves large integer amount strings with separators in Persian and caps title at 255 chars', () => {
    const hugeAmount = '9223372036854775807';
    const longEventTitle = 'A'.repeat(300);
    const content = buildOrderPaidNotificationContent({
      eventTitle: longEventTitle,
      amount: hugeAmount,
      paidAt: '2026-12-28T12:00:00Z',
    });

    expect(content.title.length).toBeLessThanOrEqual(255);
    expect(content.title).toContain('تأیید خرید بلیت: ');
    expect(content.message).toContain('9,223,372,036,854,775,807');
    expect(content.message).toContain('تومان');
    expect(content.message).toContain('2026/12/28 ساعت 15:30');
    expect(content.message).toContain('(به وقت تهران)');
  });

  it('formats exact integers and Asia/Tehran timestamps without floating-point coercion', () => {
    expect(formatExactIntegerWithSeparators('0009007199254740993123')).toBe(
      '9,007,199,254,740,993,123',
    );
    expect(formatExactIntegerWithSeparators('0')).toBe('0');
    expect(formatTimestampInTehranDisplay('2026-12-28T12:00:00Z')).toBe(
      '2026/12/28 ساعت 15:30',
    );
  });
});

describe('runSmsMockSimulation', () => {
  const baseTime = new Date('2026-12-28T12:00:00.000Z');

  it('SUCCESS produces exactly 1 SUCCESS attempt', () => {
    const result = runSmsMockSimulation('SUCCESS', baseTime);
    expect(result.finalStatus).toBe('SUCCESS');
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0].status).toBe('SUCCESS');
  });

  it('FAIL_FIRST_TWO_THEN_SUCCESS produces 2 FAILED and 1 SUCCESS attempt (3 total)', () => {
    const result = runSmsMockSimulation('FAIL_FIRST_TWO_THEN_SUCCESS', baseTime);
    expect(result.finalStatus).toBe('SUCCESS');
    expect(result.attempts).toHaveLength(3);
    expect(result.attempts.map((a) => a.status)).toEqual([
      'FAILED',
      'FAILED',
      'SUCCESS',
    ]);
    expect(result.attempts[2].attemptedAt.getTime()).toBeGreaterThan(
      result.attempts[1].attemptedAt.getTime(),
    );
  });

  it('FAIL_ALWAYS produces exactly 3 FAILED attempts and final status FAILED', () => {
    const result = runSmsMockSimulation('FAIL_ALWAYS', baseTime);
    expect(result.finalStatus).toBe('FAILED');
    expect(result.attempts).toHaveLength(3);
    expect(result.attempts.every((a) => a.status === 'FAILED')).toBe(true);
  });
});

describe('NotificationsService idempotency, delivery, and REST security', () => {
  it('handles concurrent duplicate OrderPaid deliveries atomically with 1 notification and 1 attempt', async () => {
    const db = createFakeNotificationDb();
    const service = new NotificationsService(db.prisma, createSmsAdapter('SUCCESS'));

    const input = {
      tenantId: TENANT_A,
      orderId: ORDER_1,
      userId: USER_1,
      eventTitle: 'Tehran Jazz Night',
      amount: '9007199254740993123',
      paidAt: '2026-12-28T12:00:00Z',
    };

    const [r1, r2, r3] = await Promise.all([
      service.recordOrderPaidNotification(input),
      service.recordOrderPaidNotification(input),
      service.recordOrderPaidNotification(input),
    ]);

    const expectedId = deriveOrderPaidNotificationId(TENANT_A, ORDER_1);
    expect(r1.notificationId).toBe(expectedId);
    expect(r2.notificationId).toBe(expectedId);
    expect(r3.notificationId).toBe(expectedId);
    expect([r1, r2, r3].filter((r) => !r.isDuplicate)).toHaveLength(1);
    expect([r1, r2, r3].filter((r) => r.isDuplicate)).toHaveLength(2);
    expect(db.notifications.size).toBe(1);
    expect(db.attempts.size).toBe(1);

    const saved = db.notifications.get(expectedId)!;
    expect(saved.channel).toBe(NotificationChannel.IN_APP);
    expect(saved.status).toBe(NotificationStatus.SUCCESS);
    expect(saved.readAt).toBeNull();
    expect(saved.message).toContain('9,007,199,254,740,993,123');
    expect(saved.message).toContain('تومان');
  });

  it('rejects conflicting immutable payload on duplicate OrderPaid ID without overwriting', async () => {
    const db = createFakeNotificationDb();
    const service = new NotificationsService(db.prisma, createSmsAdapter('SUCCESS'));

    await service.recordOrderPaidNotification({
      tenantId: TENANT_A,
      orderId: ORDER_1,
      userId: USER_1,
      eventTitle: 'Original Event',
      amount: '1000',
      paidAt: '2026-12-28T12:00:00Z',
    });

    await expect(
      service.recordOrderPaidNotification({
        tenantId: TENANT_A,
        orderId: ORDER_1,
        userId: USER_2,
        eventTitle: 'Tampered Event',
        amount: '9999',
        paidAt: '2026-12-28T12:00:00Z',
      }),
    ).rejects.toThrow(NotificationIntegrityConflictError);

    const saved = db.notifications.get(
      deriveOrderPaidNotificationId(TENANT_A, ORDER_1),
    )!;
    expect(saved.recipientUserId).toBe(USER_1);
    expect(saved.title).toContain('Original Event');
  });

  it('recovers CampaignMessageRequested duplicates without re-executing SMS_MOCK or creating new attempts', async () => {
    const db = createFakeNotificationDb();
    const adapter = createSmsAdapter('FAIL_FIRST_TWO_THEN_SUCCESS');
    const deliverSpy = jest.spyOn(adapter, 'deliver');
    const service = new NotificationsService(db.prisma, adapter);

    const input = {
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      channel: 'SMS_MOCK',
      title: 'Concert Update',
      message: 'Doors open at 19:00',
    };

    const [first, second] = await Promise.all([
      service.processCampaignMessageNotification(input),
      service.processCampaignMessageNotification(input),
    ]);

    expect(deliverSpy).toHaveBeenCalledTimes(1);
    expect(db.notifications.size).toBe(1);
    expect(db.attempts.size).toBe(3);
    expect(first.finalStatus).toBe('SUCCESS');
    expect(second.finalStatus).toBe('SUCCESS');
    expect(second.attemptedAt.toISOString()).toBe(first.attemptedAt.toISOString());

    const notif = db.notifications.get(
      deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1),
    )!;
    expect(notif.readAt).toBeNull();
  });

  it('persists FAIL_ALWAYS SMS_MOCK as 3 FAILED attempts and FAILED notification status', async () => {
    const db = createFakeNotificationDb();
    const service = new NotificationsService(db.prisma, createSmsAdapter('FAIL_ALWAYS'));

    const outcome = await service.processCampaignMessageNotification({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      channel: 'SMS_MOCK',
      title: 'Reminder',
      message: 'Event starts soon',
    });

    expect(outcome.finalStatus).toBe('FAILED');
    expect(outcome.errorMessage).toContain('attempt 3 of 3');
    expect(db.attempts.size).toBe(3);
    expect(
      [...db.attempts.values()].every(
        (a) => a.status === DeliveryAttemptStatus.FAILED,
      ),
    ).toBe(true);
  });

  it('rejects unsupported legacy channels (EMAIL, SMS, PUSH)', async () => {
    const db = createFakeNotificationDb();
    const service = new NotificationsService(db.prisma, createSmsAdapter('SUCCESS'));

    for (const channel of ['EMAIL', 'SMS', 'PUSH']) {
      await expect(
        service.processCampaignMessageNotification({
          tenantId: TENANT_A,
          campaignId: CAMPAIGN_1,
          recipientUserId: USER_1,
          channel,
          title: 'Hello',
          message: 'World',
        }),
      ).rejects.toThrow(UnsupportedNotificationChannelError);
    }
    expect(db.notifications.size).toBe(0);
  });

  it('throws NotificationRecoveryAnomalyError if a duplicate sees a committed PENDING row with no attempts', async () => {
    const db = createFakeNotificationDb();
    const service = new NotificationsService(db.prisma, createSmsAdapter('SUCCESS'));
    const notifId = deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1);

    db.notifications.set(notifId, {
      id: notifId,
      tenantId: TENANT_A,
      recipientUserId: USER_1,
      title: 'Title',
      message: 'Message',
      channel: NotificationChannel.SMS_MOCK,
      status: NotificationStatus.PENDING,
      createdAt: new Date(),
      readAt: null,
    });

    await expect(
      service.processCampaignMessageNotification({
        tenantId: TENANT_A,
        campaignId: CAMPAIGN_1,
        recipientUserId: USER_1,
        channel: 'SMS_MOCK',
        title: 'Title',
        message: 'Message',
      }),
    ).rejects.toThrow(NotificationRecoveryAnomalyError);
  });

  it('isolates customer inbox, unread list, and mark-as-read from other users and SMS_MOCK', async () => {
    const db = createFakeNotificationDb();
    const service = new NotificationsService(db.prisma, createSmsAdapter('SUCCESS'));
    const controller = new NotificationsController(service);

    // User 1 IN_APP campaign
    const u1InApp = await service.processCampaignMessageNotification({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      channel: 'IN_APP',
      title: 'User 1 In-App',
      message: 'Hello U1',
    });

    // User 1 SMS_MOCK campaign
    const u1Sms = await service.processCampaignMessageNotification({
      tenantId: TENANT_B,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      channel: 'SMS_MOCK',
      title: 'User 1 SMS',
      message: 'SMS U1',
    });

    // User 2 IN_APP campaign
    const u2InApp = await service.processCampaignMessageNotification({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_2,
      channel: 'IN_APP',
      title: 'User 2 In-App',
      message: 'Hello U2',
    });

    const u1Inbox = await controller.listMine(
      { id: USER_1, systemRole: 'USER' },
      { page: 1, limit: 20 },
    );
    expect(u1Inbox.items).toHaveLength(1);
    expect(u1Inbox.items[0].id).toBe(u1InApp.notificationId);

    // Cannot mark another user's notification read (returns 404 without leaking existence)
    await expect(
      controller.markAsRead(
        { id: USER_1, systemRole: 'USER' },
        u2InApp.notificationId,
      ),
    ).rejects.toThrow(AppException);

    // Cannot mark SMS_MOCK as read
    try {
      await controller.markAsRead(
        { id: USER_1, systemRole: 'USER' },
        u1Sms.notificationId,
      );
      throw new Error('Should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).getStatus()).toBe(HttpStatus.NOT_FOUND);
    }

    // Invalid UUID path parameter rejected with 400
    expect(() =>
      controller.markAsRead({ id: USER_1, systemRole: 'USER' }, 'not-a-uuid'),
    ).toThrow(AppException);

    // Repeated mark-as-read preserves original read_at timestamp
    const firstRead = await controller.markAsRead(
      { id: USER_1, systemRole: 'USER' },
      u1InApp.notificationId,
    );
    expect(firstRead.readAt).not.toBeNull();

    await new Promise((r) => setTimeout(r, 10));
    const secondRead = await controller.markAsRead(
      { id: USER_1, systemRole: 'USER' },
      u1InApp.notificationId,
    );
    expect(secondRead.readAt).toBe(firstRead.readAt);

    // Unread list excludes read notification and SMS_MOCK
    const u1Unread = await controller.listUnread(
      { id: USER_1, systemRole: 'USER' },
      { page: 1, limit: 20 },
    );
    expect(u1Unread.items).toHaveLength(0);
  });

  it('returns organizer delivery history by deterministic UUIDv5 ID and rejects missing/invalid params', async () => {
    const db = createFakeNotificationDb();
    const service = new NotificationsService(
      db.prisma,
      createSmsAdapter('FAIL_FIRST_TWO_THEN_SUCCESS'),
    );
    const organizerController = new OrganizerDeliveryHistoryController(service);

    await service.processCampaignMessageNotification({
      tenantId: TENANT_A,
      campaignId: CAMPAIGN_1,
      recipientUserId: USER_1,
      channel: 'SMS_MOCK',
      title: 'VIP Alert',
      message: 'Early access open',
    });

    const history = await organizerController.getDeliveryAttempts(
      {
        tenantId: TENANT_A,
        tenantStatus: 'ACTIVE',
        isMember: true,
        memberRole: 'OWNER',
        subscriptionStatus: 'ACTIVE',
        startsAt: null,
        endsAt: null,
        planId: null,
        planName: null,
        maxActiveEvents: null,
        maxCampaignsPerMonth: null,
      },
      CAMPAIGN_1,
      USER_1,
    );

    expect(history.notificationId).toBe(
      deriveCampaignNotificationId(TENANT_A, CAMPAIGN_1, USER_1),
    );
    expect(history.status).toBe(NotificationStatus.SUCCESS);
    expect(history.attempts).toHaveLength(3);
    expect(history.attempts.map((a) => a.status)).toEqual([
      'FAILED',
      'FAILED',
      'SUCCESS',
    ]);

    // Wrong tenant returns 404
    await expect(
      service.getCampaignRecipientDeliveryHistory(TENANT_B, CAMPAIGN_1, USER_1),
    ).rejects.toThrow(AppException);

    // Invalid UUIDs rejected
    expect(() =>
      organizerController.getDeliveryAttempts(
        {
          tenantId: TENANT_A,
          tenantStatus: 'ACTIVE',
          isMember: true,
          memberRole: 'MANAGER',
          subscriptionStatus: null,
          startsAt: null,
          endsAt: null,
          planId: null,
          planName: null,
          maxActiveEvents: null,
          maxCampaignsPerMonth: null,
        },
        'invalid-campaign-id',
        USER_1,
      ),
    ).toThrow(AppException);
  });
});

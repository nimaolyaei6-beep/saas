import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import {
  MESSAGE_TYPES,
  ROUTING_KEYS,
  SAAS_EVENTS_EXCHANGE,
  SAAS_EVENTS_EXCHANGE_TYPE,
  SERVICE_NAMES,
  campaignMessageRequestedMessageSchema,
  type CampaignMessageRequestedMessage,
} from '@event-saas/messaging-contracts';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { Prisma, type CampaignChannel } from '../../generated/prisma/client.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import type { AppEnvConfig } from '../config/env.validation.js';
import { PrismaService } from '../database/prisma.service.js';

interface BrokerReturnedMessage {
  fields?: {
    replyCode?: number;
    replyText?: string;
  };
  properties?: {
    messageId?: string;
  };
}

export const CAMPAIGN_OUTBOX_BATCH_SIZE = 20;
export const CAMPAIGN_OUTBOX_PUBLISH_INTERVAL_MS = 5_000;
export const CAMPAIGN_OUTBOX_LEASE_SECONDS = 60;
export const CAMPAIGN_OUTBOX_LEASE_RENEW_INTERVAL_MS = 20_000;
export const CAMPAIGN_OUTBOX_BASE_BACKOFF_MS = 5_000;
export const CAMPAIGN_OUTBOX_MAX_BACKOFF_MS = 300_000;
export const CAMPAIGN_CONFIRM_TIMEOUT_MS = 10_000;

export function computeCampaignPublishBackoffMs(attemptCount: number): number {
  const safeAttempts = Math.max(0, Math.min(Math.trunc(attemptCount), 6));
  return Math.min(
    CAMPAIGN_OUTBOX_BASE_BACKOFF_MS * 2 ** safeAttempts,
    CAMPAIGN_OUTBOX_MAX_BACKOFF_MS,
  );
}

export interface PendingCampaignRecipientOutboxRow {
  campaign_id: string;
  user_id: string;
  tenant_id: string;
  channel: CampaignChannel;
  title: string;
  message: string;
  created_at: Date;
  request_message_id: string;
  request_publish_attempts: number;
}

interface InFlightPublish {
  channel: ConfirmChannel;
  returnedReason: string | null;
  settled: boolean;
  timer: NodeJS.Timeout;
  reject: (err: Error) => void;
  resolve: () => void;
}

export interface PublishBatchSummary {
  claimed: number;
  published: number;
  failed: number;
}

export interface PublishBatchOptions {
  leaseSeconds?: number;
  leaseRenewIntervalMs?: number;
  confirmTimeoutMs?: number;
}

interface BatchLeaseHeartbeat {
  isOwnershipLost: (recipientKey: string) => boolean;
  waitForInFlight: () => Promise<void>;
  settleAndRelease: (recipientKey: string) => Promise<boolean>;
  markReleased: (recipientKey: string) => void;
  stop: () => Promise<void>;
}

function recipientCompositeKey(campaignId: string, userId: string): string {
  return `${campaignId}:${userId}`;
}

@Injectable()
export class CampaignOutboxPublisherService implements OnModuleDestroy {
  private readonly logger = new Logger(CampaignOutboxPublisherService.name);
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private channelInitPromise: Promise<ConfirmChannel> | null = null;
  private activeBatchPromise: Promise<PublishBatchSummary> | null = null;
  private rerunRequested = false;
  private readonly inFlightPublishes = new Map<string, InFlightPublish>();
  private isShuttingDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppEnvConfig, true>,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    await this.resetBrokerHandles(new Error('Campaign outbox publisher shutting down'));
  }

  @Interval('publish-campaign-message-requests', CAMPAIGN_OUTBOX_PUBLISH_INTERVAL_MS)
  async handleScheduledPublish(): Promise<void> {
    if (this.isShuttingDown || this.activeBatchPromise) {
      return;
    }
    try {
      await this.publishPendingBatch();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `CampaignMessageRequested publisher tick failed: ${redactSensitiveText(msg)}`,
      );
    }
  }

  async publishPendingBatch(
    limit = CAMPAIGN_OUTBOX_BATCH_SIZE,
    options: PublishBatchOptions = {},
  ): Promise<PublishBatchSummary> {
    if (this.isShuttingDown) {
      return { claimed: 0, published: 0, failed: 0 };
    }

    if (this.activeBatchPromise) {
      this.rerunRequested = true;
      return this.activeBatchPromise;
    }

    const run = this.executeSingleFlightBatches(limit, options).finally(() => {
      if (this.activeBatchPromise === run) {
        this.activeBatchPromise = null;
      }
    });
    this.activeBatchPromise = run;
    return run;
  }

  private async executeSingleFlightBatches(
    limit: number,
    options: PublishBatchOptions,
  ): Promise<PublishBatchSummary> {
    const total: PublishBatchSummary = { claimed: 0, published: 0, failed: 0 };

    while (!this.isShuttingDown) {
      this.rerunRequested = false;
      const pass = await this.runPublishBatch(limit, options);
      total.claimed += pass.claimed;
      total.published += pass.published;
      total.failed += pass.failed;

      if (!this.rerunRequested || pass.claimed === 0) {
        break;
      }
    }

    return total;
  }

  /**
   * Claims due unpublished CampaignRecipient rows using FOR UPDATE SKIP LOCKED
   * with a unique claim token and lease expiration. Renews leases via a single
   * heartbeat so queued items never lose ownership while waiting on confirms.
   * Never creates or owns Notification's queues.
   */
  private async runPublishBatch(
    limit: number,
    options: PublishBatchOptions,
  ): Promise<PublishBatchSummary> {
    const leaseSeconds = options.leaseSeconds ?? CAMPAIGN_OUTBOX_LEASE_SECONDS;
    const leaseRenewIntervalMs =
      options.leaseRenewIntervalMs ?? CAMPAIGN_OUTBOX_LEASE_RENEW_INTERVAL_MS;
    const confirmTimeoutMs =
      options.confirmTimeoutMs ?? CAMPAIGN_CONFIRM_TIMEOUT_MS;
    const claimToken = randomUUID();

    const claimed = await this.claimDueRecipients(limit, claimToken, leaseSeconds);
    if (claimed.length === 0) {
      return { claimed: 0, published: 0, failed: 0 };
    }

    let published = 0;
    let failed = 0;

    const heartbeat = this.startBatchLeaseHeartbeat(
      claimed.map((row) => ({ campaignId: row.campaign_id, userId: row.user_id })),
      claimToken,
      leaseSeconds,
      leaseRenewIntervalMs,
    );

    try {
      for (const row of claimed) {
        const key = recipientCompositeKey(row.campaign_id, row.user_id);
        if (this.isShuttingDown || heartbeat.isOwnershipLost(key)) {
          heartbeat.markReleased(key);
          if (heartbeat.isOwnershipLost(key)) {
            this.logger.warn(
              `Campaign outbox owner ${claimToken} lost lease for recipient ${key} before publishing; skipping.`,
            );
          }
          continue;
        }

        let usedChannel: ConfirmChannel | null = null;
        try {
          const message = this.buildEnvelope(row);
          const channel = await this.ensureConfirmChannel();
          await heartbeat.waitForInFlight();

          if (this.isShuttingDown || heartbeat.isOwnershipLost(key)) {
            this.logger.warn(
              `Campaign outbox owner ${claimToken} lost lease for recipient ${key} before broker publish; skipping.`,
            );
            continue;
          }

          usedChannel = channel;
          await this.publishMandatoryWithConfirm(channel, message, confirmTimeoutMs);

          if (await heartbeat.settleAndRelease(key)) {
            this.logger.warn(
              `Stale campaign outbox owner ${claimToken} skipped finalization for recipient ${key} (lease lost while publish in flight).`,
            );
            continue;
          }

          const finalized = await this.prisma.campaignRecipient.updateMany({
            where: {
              campaignId: row.campaign_id,
              userId: row.user_id,
              requestClaimToken: claimToken,
              requestPublishedAt: null,
            },
            data: {
              requestPublishedAt: new Date(),
              requestNextPublishAt: null,
              requestLastPublishError: null,
              requestClaimToken: null,
              requestClaimExpiresAt: null,
            },
          });

          if (finalized.count === 1) {
            published += 1;
          } else {
            this.logger.warn(
              `Stale campaign outbox owner ${claimToken} skipped finalization for recipient ${key} (ownership changed or already published).`,
            );
          }
        } catch (error) {
          if (await heartbeat.settleAndRelease(key)) {
            this.logger.warn(
              `Stale campaign outbox owner ${claimToken} skipped failure update for recipient ${key} (ownership lost).`,
            );
            continue;
          }

          failed += 1;
          const nextAttempts = row.request_publish_attempts + 1;
          const backoffMs = computeCampaignPublishBackoffMs(nextAttempts);
          const sanitizedError = redactSensitiveText(
            error instanceof Error ? error.message : String(error),
          ).slice(0, 1000);

          this.logger.warn(
            `Failed to publish CampaignMessageRequested ${row.request_message_id} (attempt ${nextAttempts}, retrying in ${backoffMs}ms): ${sanitizedError}`,
          );

          const updated = await this.prisma.campaignRecipient.updateMany({
            where: {
              campaignId: row.campaign_id,
              userId: row.user_id,
              requestClaimToken: claimToken,
              requestPublishedAt: null,
            },
            data: {
              requestPublishAttempts: nextAttempts,
              requestNextPublishAt: new Date(Date.now() + backoffMs),
              requestLastPublishError: sanitizedError,
              requestClaimToken: null,
              requestClaimExpiresAt: null,
            },
          });

          if (updated.count !== 1) {
            this.logger.warn(
              `Stale campaign outbox owner ${claimToken} skipped failure update for recipient ${key} (ownership changed or already published).`,
            );
          }

          if (usedChannel) {
            await this.resetBrokerHandles(
              error instanceof Error ? error : new Error(sanitizedError),
              usedChannel,
            );
          }
        } finally {
          heartbeat.markReleased(key);
        }
      }
    } finally {
      await heartbeat.stop();
    }

    return { claimed: claimed.length, published, failed };
  }

  /**
   * Builds and validates the CampaignMessageRequested v1 envelope using the
   * shared messaging contract. tenantId stays strictly in the envelope, and
   * messageId stays strictly equal to the stored request_message_id across retries.
   */
  buildEnvelope(
    row: PendingCampaignRecipientOutboxRow,
  ): CampaignMessageRequestedMessage {
    const envelope: CampaignMessageRequestedMessage = {
      messageId: row.request_message_id,
      messageType: MESSAGE_TYPES.CAMPAIGN_MESSAGE_REQUESTED,
      version: 1,
      occurredAt: new Date(row.created_at).toISOString(),
      producer: SERVICE_NAMES.AUDIENCE,
      tenantId: row.tenant_id,
      data: {
        campaignId: row.campaign_id,
        recipientUserId: row.user_id,
        channel: row.channel,
        title: row.title,
        message: row.message,
      },
    };

    return campaignMessageRequestedMessageSchema.parse(
      envelope,
    ) as CampaignMessageRequestedMessage;
  }

  async renewClaimLease(
    campaignId: string,
    userId: string,
    claimToken: string,
    leaseSeconds = CAMPAIGN_OUTBOX_LEASE_SECONDS,
  ): Promise<boolean> {
    const renewed = await this.prisma.$executeRaw(
      Prisma.sql`
        UPDATE "campaign_recipients"
        SET "request_claim_expires_at" = NOW() + (${leaseSeconds} * INTERVAL '1 second')
        WHERE "campaign_id" = ${campaignId}::uuid
          AND "user_id" = ${userId}::uuid
          AND "request_claim_token" = ${claimToken}::uuid
          AND "request_published_at" IS NULL
      `,
    );
    return Number(renewed) === 1;
  }

  private startBatchLeaseHeartbeat(
    recipients: readonly { campaignId: string; userId: string }[],
    claimToken: string,
    leaseSeconds: number,
    intervalMs: number,
  ): BatchLeaseHeartbeat {
    const entries = new Map<string, { campaignId: string; userId: string }>();
    for (const r of recipients) {
      entries.set(recipientCompositeKey(r.campaignId, r.userId), r);
    }
    const lostKeys = new Set<string>();

    if (intervalMs <= 0 || entries.size === 0) {
      return {
        isOwnershipLost: (key) => lostKeys.has(key),
        waitForInFlight: async () => undefined,
        settleAndRelease: async (key) => {
          entries.delete(key);
          return lostKeys.has(key);
        },
        markReleased: (key) => {
          entries.delete(key);
        },
        stop: async () => undefined,
      };
    }

    let stopped = false;
    let inFlight: Promise<void> | null = null;

    const timer = setInterval(() => {
      if (stopped || inFlight || entries.size === 0) {
        return;
      }
      const snapshot = [...entries.entries()];
      inFlight = Promise.all(
        snapshot.map(async ([key, target]) => {
          if (!entries.has(key) || stopped) {
            return;
          }
          try {
            const ok = await this.renewClaimLease(
              target.campaignId,
              target.userId,
              claimToken,
              leaseSeconds,
            );
            if (!ok) {
              lostKeys.add(key);
              entries.delete(key);
              this.logger.warn(
                `Campaign outbox lease renewal returned false for recipient ${key}; marking ownership lost.`,
              );
            }
          } catch (error) {
            lostKeys.add(key);
            entries.delete(key);
            const msg = error instanceof Error ? error.message : String(error);
            this.logger.warn(
              `Campaign outbox lease renewal failed for recipient ${key}: ${redactSensitiveText(msg)}`,
            );
          }
        }),
      )
        .then(() => undefined)
        .finally(() => {
          inFlight = null;
        });
    }, intervalMs);
    timer.unref?.();

    const waitForInFlight = async (): Promise<void> => {
      const current = inFlight;
      if (current) {
        await current;
      }
    };

    return {
      isOwnershipLost: (key) => lostKeys.has(key),
      waitForInFlight,
      settleAndRelease: async (key) => {
        await waitForInFlight();
        entries.delete(key);
        return lostKeys.has(key);
      },
      markReleased: (key) => {
        entries.delete(key);
      },
      stop: async () => {
        stopped = true;
        clearInterval(timer);
        await waitForInFlight();
      },
    };
  }

  private async claimDueRecipients(
    limit: number,
    claimToken: string,
    leaseSeconds: number,
  ): Promise<PendingCampaignRecipientOutboxRow[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<PendingCampaignRecipientOutboxRow[]>(
        Prisma.sql`
          SELECT
            cr."campaign_id",
            cr."user_id",
            c."tenant_id",
            c."channel",
            c."title",
            c."message",
            cr."created_at",
            cr."request_message_id",
            cr."request_publish_attempts"
          FROM "campaign_recipients" cr
          INNER JOIN "campaigns" c ON c."id" = cr."campaign_id"
          WHERE cr."request_published_at" IS NULL
            AND (cr."request_next_publish_at" IS NULL OR cr."request_next_publish_at" <= NOW())
            AND (cr."request_claim_expires_at" IS NULL OR cr."request_claim_expires_at" <= NOW())
          ORDER BY cr."created_at" ASC, cr."campaign_id" ASC, cr."user_id" ASC
          LIMIT ${limit}
          FOR UPDATE OF cr SKIP LOCKED
        `,
      );

      if (rows.length === 0) {
        return [];
      }

      const keyTuples = rows.map(
        (r) => Prisma.sql`(${r.campaign_id}::uuid, ${r.user_id}::uuid)`,
      );

      await tx.$executeRaw(
        Prisma.sql`
          UPDATE "campaign_recipients"
          SET "request_claim_token" = ${claimToken}::uuid,
              "request_claim_expires_at" = NOW() + (${leaseSeconds} * INTERVAL '1 second')
          WHERE ("campaign_id", "user_id") IN (${Prisma.join(keyTuples)})
            AND "request_published_at" IS NULL
        `,
      );

      return rows;
    });
  }

  private async ensureConfirmChannel(): Promise<ConfirmChannel> {
    if (this.channel) {
      return this.channel;
    }

    if (this.channelInitPromise) {
      return this.channelInitPromise;
    }

    const initPromise = this.initializeConfirmChannel().finally(() => {
      if (this.channelInitPromise === initPromise) {
        this.channelInitPromise = null;
      }
    });
    this.channelInitPromise = initPromise;
    return initPromise;
  }

  private async initializeConfirmChannel(): Promise<ConfirmChannel> {
    const rabbitMqUrl = this.configService.get('RABBITMQ_URL', { infer: true });
    const connection = await connect(rabbitMqUrl, { timeout: 5_000 });
    let createdChannel: ConfirmChannel | null = null;

    connection.on('error', (err) => {
      this.logger.warn(
        `RabbitMQ publisher connection error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
      );
      if (createdChannel) {
        this.rejectInFlightForChannel(
          createdChannel,
          err instanceof Error ? err : new Error('RabbitMQ connection error'),
        );
      }
      if (this.channel === createdChannel) {
        this.channel = null;
      }
      if (this.connection === connection) {
        this.connection = null;
      }
    });
    connection.on('close', () => {
      if (createdChannel) {
        this.rejectInFlightForChannel(
          createdChannel,
          new Error('RabbitMQ connection closed before confirmation'),
        );
      }
      if (this.channel === createdChannel) {
        this.channel = null;
      }
      if (this.connection === connection) {
        this.connection = null;
      }
    });

    try {
      const channel = await connection.createConfirmChannel();
      createdChannel = channel;

      channel.on('error', (err) => {
        this.logger.warn(
          `RabbitMQ publisher confirm channel error: ${redactSensitiveText(err?.message ?? 'unknown')}`,
        );
        this.rejectInFlightForChannel(
          channel,
          err instanceof Error ? err : new Error('RabbitMQ confirm channel error'),
        );
        if (this.channel === channel) {
          this.channel = null;
        }
      });
      channel.on('close', () => {
        this.rejectInFlightForChannel(
          channel,
          new Error('RabbitMQ confirm channel closed before confirmation'),
        );
        if (this.channel === channel) {
          this.channel = null;
        }
      });
      channel.on('return', (msg: BrokerReturnedMessage) => {
        this.handleReturnedMessage(msg, channel);
      });

      // Assert ONLY the shared durable topic exchange. NEVER declare Notification's queues.
      await channel.assertExchange(SAAS_EVENTS_EXCHANGE, SAAS_EVENTS_EXCHANGE_TYPE, {
        durable: true,
      });

      this.connection = connection;
      this.channel = channel;
      return channel;
    } catch (error) {
      if (createdChannel) {
        await createdChannel.close().catch(() => undefined);
      }
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  private handleReturnedMessage(
    msg: BrokerReturnedMessage,
    sourceChannel?: ConfirmChannel,
  ): void {
    const messageId = msg?.properties?.messageId;
    const replyCode = msg?.fields?.replyCode ?? 312;
    const replyText = msg?.fields?.replyText ?? 'NO_ROUTE';
    const reason = `CampaignMessageRequested was returned as unroutable by RabbitMQ (${replyCode} ${replyText})`;

    if (typeof messageId === 'string' && messageId.length > 0) {
      const pending = this.inFlightPublishes.get(messageId);
      if (pending && (!sourceChannel || pending.channel === sourceChannel)) {
        pending.returnedReason = reason;
        if (!pending.settled) {
          pending.settled = true;
          clearTimeout(pending.timer);
          this.inFlightPublishes.delete(messageId);
          pending.reject(new Error(`${reason} [messageId=${messageId}]`));
        }
      }
      return;
    }

    if (sourceChannel) {
      this.rejectInFlightForChannel(sourceChannel, new Error(reason));
    } else {
      this.rejectAllInFlight(new Error(reason));
    }
  }

  private publishMandatoryWithConfirm(
    channel: ConfirmChannel,
    message: CampaignMessageRequestedMessage,
    confirmTimeoutMs = CAMPAIGN_CONFIRM_TIMEOUT_MS,
  ): Promise<void> {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    const timestamp = Math.floor(new Date(message.occurredAt).getTime() / 1000);
    const messageId = message.messageId;

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.inFlightPublishes.get(messageId);
        if (entry && !entry.settled) {
          entry.settled = true;
          this.inFlightPublishes.delete(messageId);
          reject(
            new Error(
              `Timed out waiting for RabbitMQ publisher confirm (${confirmTimeoutMs}ms) [messageId=${messageId}]`,
            ),
          );
        }
      }, confirmTimeoutMs);
      timer.unref?.();

      const entry: InFlightPublish = {
        channel,
        returnedReason: null,
        settled: false,
        timer,
        resolve,
        reject,
      };
      this.inFlightPublishes.set(messageId, entry);

      try {
        channel.publish(
          SAAS_EVENTS_EXCHANGE,
          ROUTING_KEYS.CAMPAIGN_MESSAGE_REQUESTED_V1,
          body,
          {
            persistent: true,
            mandatory: true,
            contentType: 'application/json',
            contentEncoding: 'utf-8',
            messageId,
            type: message.messageType,
            timestamp,
          },
          (err) => {
            if (entry.settled) {
              return;
            }
            entry.settled = true;
            clearTimeout(entry.timer);
            if (this.inFlightPublishes.get(messageId) === entry) {
              this.inFlightPublishes.delete(messageId);
            }

            if (err) {
              entry.reject(
                err instanceof Error
                  ? err
                  : new Error('RabbitMQ broker NACKed CampaignMessageRequested publish'),
              );
              return;
            }

            if (entry.returnedReason) {
              entry.reject(new Error(`${entry.returnedReason} [messageId=${messageId}]`));
              return;
            }

            entry.resolve();
          },
        );
      } catch (syncError) {
        if (!entry.settled) {
          entry.settled = true;
          clearTimeout(entry.timer);
          if (this.inFlightPublishes.get(messageId) === entry) {
            this.inFlightPublishes.delete(messageId);
          }
          entry.reject(
            syncError instanceof Error ? syncError : new Error(String(syncError)),
          );
        }
      }
    });
  }

  private rejectInFlightForChannel(channel: ConfirmChannel, error: Error): void {
    for (const [messageId, entry] of this.inFlightPublishes.entries()) {
      if (entry.channel !== channel) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightPublishes.delete(messageId);
    }
  }

  private rejectAllInFlight(error: Error): void {
    for (const [messageId, entry] of this.inFlightPublishes.entries()) {
      if (!entry.settled) {
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      this.inFlightPublishes.delete(messageId);
    }
  }

  private async resetBrokerHandles(
    reason?: Error,
    expectedChannel?: ConfirmChannel,
  ): Promise<void> {
    if (expectedChannel) {
      if (reason) {
        this.rejectInFlightForChannel(expectedChannel, reason);
      }
      if (this.channel !== expectedChannel) {
        return;
      }
      const connection = this.connection;
      this.channel = null;
      this.connection = null;

      await expectedChannel.close().catch(() => undefined);
      if (connection) {
        await connection.close().catch(() => undefined);
      }
      return;
    }

    if (reason) {
      this.rejectAllInFlight(reason);
    }
    const channel = this.channel;
    const connection = this.connection;
    this.channel = null;
    this.connection = null;

    if (channel) {
      await channel.close().catch(() => undefined);
    }
    if (connection) {
      await connection.close().catch(() => undefined);
    }
  }
}

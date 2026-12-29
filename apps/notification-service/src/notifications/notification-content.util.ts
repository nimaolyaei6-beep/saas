export const SUPPORTED_NOTIFICATION_CHANNELS = ['IN_APP', 'SMS_MOCK'] as const;
export type SupportedNotificationChannel =
  (typeof SUPPORTED_NOTIFICATION_CHANNELS)[number];

export const MAX_NOTIFICATION_TITLE_LENGTH = 255;

export function isSupportedNotificationChannel(
  channel: string,
): channel is SupportedNotificationChannel {
  return (SUPPORTED_NOTIFICATION_CHANNELS as readonly string[]).includes(channel);
}

export class NotificationIntegrityConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotificationIntegrityConflictError';
  }
}

export class NotificationRecoveryAnomalyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotificationRecoveryAnomalyError';
  }
}

export class UnsupportedNotificationChannelError extends Error {
  constructor(channel: string) {
    super(`Unsupported notification channel "${channel}". Only IN_APP and SMS_MOCK are supported.`);
    this.name = 'UnsupportedNotificationChannelError';
  }
}

export interface OrderPaidContentInput {
  eventTitle: string;
  amount: string;
  paidAt: string;
}

export interface DerivedNotificationContent {
  title: string;
  message: string;
}

/**
 * Derives a deterministic, concise In-App purchase confirmation title and message
 * from approved OrderPaid fields. Always keeps amount as an exact string without
 * converting to JavaScript Number, and never invents personal data.
 */
export function buildOrderPaidNotificationContent(
  input: OrderPaidContentInput,
): DerivedNotificationContent {
  const cleanEventTitle = input.eventTitle.trim();
  const titlePrefix = 'Purchase confirmed: ';
  const maxEventTitleLength = MAX_NOTIFICATION_TITLE_LENGTH - titlePrefix.length;
  const truncatedTitle =
    cleanEventTitle.length > maxEventTitleLength
      ? cleanEventTitle.slice(0, maxEventTitleLength).trimEnd()
      : cleanEventTitle;

  const title = `${titlePrefix}${truncatedTitle}`.slice(
    0,
    MAX_NOTIFICATION_TITLE_LENGTH,
  );
  const message = `Your ticket purchase for "${cleanEventTitle}" (amount: ${input.amount}) was confirmed at ${input.paidAt}.`;

  return { title, message };
}

export interface ImmutableNotificationIdentity {
  tenantId: string | null;
  recipientUserId: string;
  channel: string;
  title: string;
  message: string;
}

/**
 * Verifies that an existing persisted Notification matches the incoming request's
 * immutable business identity. Never overwrites conflicting records silently.
 */
export function assertMatchingNotificationIdentity(
  existing: ImmutableNotificationIdentity,
  expected: ImmutableNotificationIdentity,
  notificationId: string,
): void {
  const existingTenant = existing.tenantId ? existing.tenantId.toLowerCase() : null;
  const expectedTenant = expected.tenantId ? expected.tenantId.toLowerCase() : null;

  if (
    existingTenant !== expectedTenant ||
    existing.recipientUserId.toLowerCase() !== expected.recipientUserId.toLowerCase() ||
    existing.channel !== expected.channel ||
    existing.title !== expected.title ||
    existing.message !== expected.message
  ) {
    throw new NotificationIntegrityConflictError(
      `Existing notification ${notificationId} conflicts with incoming immutable business fields.`,
    );
  }
}

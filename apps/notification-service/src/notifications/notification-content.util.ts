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

const TEHRAN_DISPLAY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Formats an exact integer decimal string with ASCII comma thousand separators
 * strictly via string manipulation — never passes through JavaScript Number.
 */
export function formatExactIntegerWithSeparators(raw: string): string {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return trimmed;
  }
  const normalized = trimmed.replace(/^0+(?=\d)/, '');
  return normalized.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Formats an ISO timestamp into Asia/Tehran local display format: YYYY/MM/DD ساعت HH:mm.
 */
export function formatTimestampInTehranDisplay(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp;
  }
  const parts = TEHRAN_DISPLAY_FORMATTER.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}/${get('month')}/${get('day')} ساعت ${get('hour')}:${get('minute')}`;
}

/**
 * Derives a deterministic, natural Persian In-App purchase confirmation title
 * and message from approved OrderPaid fields. Always keeps amount as an exact
 * string without converting to JavaScript Number, and never invents personal data.
 */
export function buildOrderPaidNotificationContent(
  input: OrderPaidContentInput,
): DerivedNotificationContent {
  const cleanEventTitle = input.eventTitle.trim();
  const titlePrefix = 'تأیید خرید بلیت: ';
  const maxEventTitleLength = MAX_NOTIFICATION_TITLE_LENGTH - titlePrefix.length;
  const truncatedTitle =
    cleanEventTitle.length > maxEventTitleLength
      ? cleanEventTitle.slice(0, maxEventTitleLength).trimEnd()
      : cleanEventTitle;

  const title = `${titlePrefix}${truncatedTitle}`.slice(
    0,
    MAX_NOTIFICATION_TITLE_LENGTH,
  );
  const formattedAmount = formatExactIntegerWithSeparators(input.amount);
  const formattedPaidAt = formatTimestampInTehranDisplay(input.paidAt);
  const message = `خرید بلیت شما برای رویداد «${cleanEventTitle}» به مبلغ ${formattedAmount} تومان در تاریخ ${formattedPaidAt} (به وقت تهران) با موفقیت ثبت شد.`;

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

import { createHash } from 'node:crypto';

/**
 * Fixed application UUIDv5 namespace for deterministic Notification Service IDs.
 * Never regenerate or change this value across deployments.
 */
export const NOTIFICATION_UUID_NAMESPACE = '86000293-8ba7-45b2-b2f6-0090edffd437' as const;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidToBytes(uuid: string): Buffer {
  const normalized = uuid.trim();
  if (!UUID_REGEX.test(normalized)) {
    throw new Error(`Invalid UUID namespace: "${uuid}"`);
  }
  return Buffer.from(normalized.replaceAll('-', ''), 'hex');
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Computes an RFC 4122 / RFC 9562 UUIDv5 (SHA-1) from a namespace UUID and UTF-8 name.
 */
export function generateUuidV5(name: string, namespace: string = NOTIFICATION_UUID_NAMESPACE): string {
  const namespaceBytes = uuidToBytes(namespace);
  const nameBytes = Buffer.from(name, 'utf8');

  const hash = createHash('sha1').update(namespaceBytes).update(nameBytes).digest();
  const uuidBytes = Buffer.from(hash.subarray(0, 16));

  // Set version to 5 (0101xxxx)
  uuidBytes[6] = (uuidBytes[6] & 0x0f) | 0x50;
  // Set variant to RFC 4122 (10xxxxxx)
  uuidBytes[8] = (uuidBytes[8] & 0x3f) | 0x80;

  return bytesToUuid(uuidBytes);
}

function normalizeUuidSegment(value: string, label: string): string {
  const normalized = value.trim().toLowerCase();
  if (!UUID_REGEX.test(normalized)) {
    throw new Error(`Invalid ${label} UUID segment`);
  }
  return normalized;
}

export function deriveOrderPaidNotificationId(tenantId: string, orderId: string): string {
  const t = normalizeUuidSegment(tenantId, 'tenantId');
  const o = normalizeUuidSegment(orderId, 'orderId');
  return generateUuidV5(`order-paid:v1:${t}:${o}`, NOTIFICATION_UUID_NAMESPACE);
}

export function deriveCampaignNotificationId(
  tenantId: string,
  campaignId: string,
  recipientUserId: string,
): string {
  const t = normalizeUuidSegment(tenantId, 'tenantId');
  const c = normalizeUuidSegment(campaignId, 'campaignId');
  const r = normalizeUuidSegment(recipientUserId, 'recipientUserId');
  return generateUuidV5(`campaign-notification:v1:${t}:${c}:${r}`, NOTIFICATION_UUID_NAMESPACE);
}

export function deriveCampaignDeliveryResultMessageId(
  tenantId: string,
  campaignId: string,
  recipientUserId: string,
): string {
  const t = normalizeUuidSegment(tenantId, 'tenantId');
  const c = normalizeUuidSegment(campaignId, 'campaignId');
  const r = normalizeUuidSegment(recipientUserId, 'recipientUserId');
  return generateUuidV5(
    `campaign-delivery-result:v1:${t}:${c}:${r}`,
    NOTIFICATION_UUID_NAMESPACE,
  );
}

export function deriveDeliveryAttemptId(
  notificationId: string,
  attemptNumber: number,
): string {
  const n = normalizeUuidSegment(notificationId, 'notificationId');
  if (!Number.isInteger(attemptNumber) || attemptNumber < 1) {
    throw new Error(`Invalid attemptNumber: ${attemptNumber}`);
  }
  return generateUuidV5(`delivery-attempt:v1:${n}:${attemptNumber}`, NOTIFICATION_UUID_NAMESPACE);
}

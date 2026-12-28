import { z } from 'zod';
import { MESSAGE_TYPES, ROUTING_KEYS, SERVICE_NAMES } from '../constants.js';
import { createMessageEnvelopeSchema, isoUtcTimestampSchema, type MessageEnvelope } from '../envelope.js';

export const campaignDeliveryStatusSchema = z.enum([
  'SENT',
  'DELIVERED',
  'SUCCESS',
  'FAILED',
]);
export type CampaignDeliveryStatus = z.infer<typeof campaignDeliveryStatusSchema>;

export const campaignDeliveryResultDataSchema = z
  .object({
    campaignId: z.string().uuid(),
    recipientUserId: z.string().uuid(),
    status: campaignDeliveryStatusSchema,
    attemptedAt: isoUtcTimestampSchema,
    errorMessage: z.string().min(1).max(1000).optional(),
  })
  .strict();

export type CampaignDeliveryResultData = z.infer<typeof campaignDeliveryResultDataSchema>;

export const campaignDeliveryResultMessageSchema = createMessageEnvelopeSchema(
  z.literal(MESSAGE_TYPES.CAMPAIGN_DELIVERY_RESULT),
  z.literal(SERVICE_NAMES.NOTIFICATION),
  campaignDeliveryResultDataSchema,
);

export type CampaignDeliveryResultMessage = MessageEnvelope<
  typeof MESSAGE_TYPES.CAMPAIGN_DELIVERY_RESULT,
  typeof SERVICE_NAMES.NOTIFICATION,
  CampaignDeliveryResultData
>;

export const CAMPAIGN_DELIVERY_RESULT_CONTRACT = {
  messageType: MESSAGE_TYPES.CAMPAIGN_DELIVERY_RESULT,
  version: 1 as const,
  routingKey: ROUTING_KEYS.CAMPAIGN_DELIVERY_RESULT_V1,
  producer: SERVICE_NAMES.NOTIFICATION,
  consumers: [SERVICE_NAMES.AUDIENCE] as const,
  schema: campaignDeliveryResultMessageSchema,
} as const;

import { z } from 'zod';
import { MESSAGE_TYPES, ROUTING_KEYS, SERVICE_NAMES } from '../constants.js';
import { createMessageEnvelopeSchema, type MessageEnvelope } from '../envelope.js';

export const campaignChannelSchema = z.enum([
  'EMAIL',
  'SMS',
  'SMS_MOCK',
  'PUSH',
  'IN_APP',
]);
export type CampaignChannel = z.infer<typeof campaignChannelSchema>;

export const campaignMessageRequestedDataSchema = z
  .object({
    campaignId: z.string().uuid(),
    recipientUserId: z.string().uuid(),
    channel: campaignChannelSchema,
    title: z.string().min(1).max(255),
    message: z.string().min(1),
  })
  .strict();

export type CampaignMessageRequestedData = z.infer<typeof campaignMessageRequestedDataSchema>;

export const campaignMessageRequestedMessageSchema = createMessageEnvelopeSchema(
  z.literal(MESSAGE_TYPES.CAMPAIGN_MESSAGE_REQUESTED),
  z.literal(SERVICE_NAMES.AUDIENCE),
  campaignMessageRequestedDataSchema,
);

export type CampaignMessageRequestedMessage = MessageEnvelope<
  typeof MESSAGE_TYPES.CAMPAIGN_MESSAGE_REQUESTED,
  typeof SERVICE_NAMES.AUDIENCE,
  CampaignMessageRequestedData
>;

export const CAMPAIGN_MESSAGE_REQUESTED_CONTRACT = {
  messageType: MESSAGE_TYPES.CAMPAIGN_MESSAGE_REQUESTED,
  version: 1 as const,
  routingKey: ROUTING_KEYS.CAMPAIGN_MESSAGE_REQUESTED_V1,
  producer: SERVICE_NAMES.AUDIENCE,
  consumers: [SERVICE_NAMES.NOTIFICATION] as const,
  schema: campaignMessageRequestedMessageSchema,
} as const;

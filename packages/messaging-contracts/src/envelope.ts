import { z } from 'zod';
import { MESSAGE_TYPES, SERVICE_NAMES } from './constants.js';

export const isoUtcTimestampSchema = z
  .string()
  .datetime({ offset: true })
  .refine((val) => val.endsWith('Z') || val.endsWith('+00:00'), {
    message: 'Timestamp must be in UTC ISO-8601 format',
  });

export const baseMessageEnvelopeSchema = z.object({
  messageId: z.string().uuid(),
  messageType: z.enum([
    MESSAGE_TYPES.ORDER_PAID,
    MESSAGE_TYPES.CAMPAIGN_MESSAGE_REQUESTED,
    MESSAGE_TYPES.CAMPAIGN_DELIVERY_RESULT,
  ]),
  version: z.literal(1),
  occurredAt: isoUtcTimestampSchema,
  producer: z.enum([
    SERVICE_NAMES.IDENTITY,
    SERVICE_NAMES.EVENT_MANAGEMENT,
    SERVICE_NAMES.TICKETING,
    SERVICE_NAMES.AUDIENCE,
    SERVICE_NAMES.NOTIFICATION,
  ]),
  correlationId: z.string().min(1).max(128).optional(),
  tenantId: z.string().uuid(),
  data: z.unknown(),
});

export interface MessageEnvelope<
  TMessageType extends string,
  TProducer extends string,
  TData,
> {
  messageId: string;
  messageType: TMessageType;
  version: 1;
  occurredAt: string;
  producer: TProducer;
  correlationId?: string;
  tenantId: string;
  data: TData;
}

export function createMessageEnvelopeSchema<
  TMessageType extends z.ZodLiteral<string>,
  TProducer extends z.ZodLiteral<string>,
  TData extends z.ZodTypeAny,
>(messageType: TMessageType, producer: TProducer, dataSchema: TData) {
  return z.object({
    messageId: z.string().uuid(),
    messageType,
    version: z.literal(1),
    occurredAt: isoUtcTimestampSchema,
    producer,
    correlationId: z.string().min(1).max(128).optional(),
    tenantId: z.string().uuid(),
    data: dataSchema,
  });
}

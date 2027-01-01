import { z } from 'zod';
import { MESSAGE_TYPES, ROUTING_KEYS, SERVICE_NAMES } from '../constants.js';
import { createMessageEnvelopeSchema, isoUtcTimestampSchema, type MessageEnvelope } from '../envelope.js';

export const MAX_PG_BIGINT = 9223372036854775807n;

export const nonNegativeBigIntStringSchema = z
  .string()
  .regex(/^\d+$/, 'Amount must be a non-negative integer decimal string')
  .refine(
    (value) => {
      try {
        const parsed = BigInt(value);
        return parsed >= 0n && parsed <= MAX_PG_BIGINT;
      } catch {
        return false;
      }
    },
    { message: 'Amount must be between 0 and 9223372036854775807' },
  );

export const orderPaidDataSchema = z
  .object({
    orderId: z.string().uuid(),
    userId: z.string().uuid(),
    sessionId: z.string().uuid(),
    eventId: z.string().uuid(),
    eventTitle: z.string().min(1).max(255),
    eventCategory: z.string().min(1).max(100),
    amount: nonNegativeBigIntStringSchema,
    paidAt: isoUtcTimestampSchema,
    venueCity: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .strict();

export type OrderPaidData = z.infer<typeof orderPaidDataSchema>;

export const orderPaidMessageSchema = createMessageEnvelopeSchema(
  z.literal(MESSAGE_TYPES.ORDER_PAID),
  z.literal(SERVICE_NAMES.TICKETING),
  orderPaidDataSchema,
);

export type OrderPaidMessage = MessageEnvelope<
  typeof MESSAGE_TYPES.ORDER_PAID,
  typeof SERVICE_NAMES.TICKETING,
  OrderPaidData
>;

export const ORDER_PAID_CONTRACT = {
  messageType: MESSAGE_TYPES.ORDER_PAID,
  version: 1 as const,
  routingKey: ROUTING_KEYS.ORDER_PAID_V1,
  producer: SERVICE_NAMES.TICKETING,
  consumers: [SERVICE_NAMES.AUDIENCE, SERVICE_NAMES.NOTIFICATION] as const,
  schema: orderPaidMessageSchema,
} as const;

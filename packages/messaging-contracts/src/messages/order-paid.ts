import { z } from 'zod';
import { MESSAGE_TYPES, ROUTING_KEYS, SERVICE_NAMES } from '../constants.js';
import { createMessageEnvelopeSchema, isoUtcTimestampSchema, type MessageEnvelope } from '../envelope.js';

export const orderPaidDataSchema = z
  .object({
    orderId: z.string().uuid(),
    userId: z.string().uuid(),
    sessionId: z.string().uuid(),
    eventId: z.string().uuid(),
    eventTitle: z.string().min(1).max(255),
    eventCategory: z.string().min(1).max(100),
    amount: z.number().nonnegative(),
    paidAt: isoUtcTimestampSchema,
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

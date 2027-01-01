import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  OrderStatus,
  PaymentStatus,
  Prisma,
  SessionSeatStatus,
} from '../../generated/prisma/client.js';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { redactSensitiveText } from '../common/logger/sanitized-logger.js';
import { acquireSessionAdvisoryLocks } from '../common/utils/locks.util.js';
import { formatBigInt } from '../common/utils/money.util.js';
import { PrismaService } from '../database/prisma.service.js';
import { EventManagementClientService } from '../event-management-client/event-management-client.service.js';
import { OrderPaidPublisherService } from '../rabbitmq/order-paid-publisher.service.js';
import {
  assertReservationAllowedByControl,
  expirePendingOrdersTx,
  lockSessionReservationControlTx,
} from '../session-seats/session-seats.service.js';
import {
  PAYMENT_PROVIDER,
  type MockPaymentOutcome,
  type PaymentProvider,
} from './payment-provider.interface.js';

type PayOrderTxOutcome =
  | {
      kind: 'PAID';
      order: {
        id: string;
        tenantId: string;
        userId: string;
        sessionId: string;
        eventId: string;
        eventTitle: string;
        eventCategory: string;
        totalAmount: bigint;
        status: OrderStatus;
        expiresAt: Date;
      };
      payment: {
        id: string;
        amount: bigint;
        status: PaymentStatus;
        transactionRef: string | null;
        paidAt: Date | null;
        orderPaidMessageId: string | null;
      };
    }
  | { kind: 'PAYMENT_FAILED'; failureReason: string }
  | { kind: 'EXPIRED' }
  | { kind: 'SALES_CLOSED' };

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventManagementClient: EventManagementClientService,
    private readonly orderPaidPublisher: OrderPaidPublisherService,
    @Inject(PAYMENT_PROVIDER)
    private readonly paymentProvider: PaymentProvider,
  ) {}

  async payOrder(
    userId: string,
    orderId: string,
    simulatedOutcome?: MockPaymentOutcome,
  ) {
    const existingOrder = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      select: {
        id: true,
        sessionId: true,
        status: true,
      },
    });

    if (!existingOrder) {
      throw new AppException(
        ERROR_CODES.ORDER_NOT_FOUND,
        'Order was not found',
        HttpStatus.NOT_FOUND,
      );
    }

    this.assertOrderStatusIsPayable(existingOrder.status);

    // Fetch authoritative Event/Session status outside the database transaction.
    // Fails closed if the event or session is undergoing cancellation/closure/sync.
    const context = await this.eventManagementClient.getSessionTicketingContext(
      existingOrder.sessionId,
    );

    if (
      context.eventStatus !== 'PUBLISHED' ||
      context.sessionStatus !== 'SCHEDULED' ||
      context.eventPendingOperation !== null ||
      context.sessionPendingOperation !== null ||
      context.salesEligible === false
    ) {
      throw new AppException(
        ERROR_CODES.SESSION_SALES_CLOSED,
        'Ticket sales for this session are no longer open',
        HttpStatus.CONFLICT,
      );
    }

    // NOTE: MockPaymentProvider is an in-process deterministic simulator with no external
    // network calls or irreversible side effects, so invoking it inside the transaction
    // preserves atomic Order/Payment/OrderItem/SessionSeat updates. A future real payment
    // gateway adapter MUST use a separate two-phase orchestration flow outside the DB
    // transaction and seat locks rather than holding locks during external network I/O.

    const txOutcome: PayOrderTxOutcome = await this.prisma.$transaction(async (tx) => {
      await acquireSessionAdvisoryLocks(tx, [existingOrder.sessionId]);

      const control = await lockSessionReservationControlTx(tx, existingOrder.sessionId);
      assertReservationAllowedByControl(control, context.sessionRevision);

      const [lockedOrder] = await tx.$queryRaw<
        Array<{
          id: string;
          tenant_id: string;
          user_id: string;
          session_id: string;
          event_id: string;
          event_title: string;
          event_category: string;
          total_amount: bigint;
          status: OrderStatus;
          expires_at: Date;
        }>
      >`
        SELECT
          id,
          tenant_id,
          user_id,
          session_id,
          event_id,
          event_title,
          event_category,
          total_amount,
          status,
          expires_at
        FROM orders
        WHERE id = ${orderId}::uuid
        FOR UPDATE
      `;

      if (!lockedOrder || lockedOrder.user_id !== userId) {
        throw new AppException(
          ERROR_CODES.ORDER_NOT_FOUND,
          'Order was not found',
          HttpStatus.NOT_FOUND,
        );
      }

      this.assertOrderStatusIsPayable(lockedOrder.status);

      const [clock] = await tx.$queryRaw<Array<{ db_now: Date }>>`
        SELECT NOW() AS db_now
      `;
      const dbNow = new Date(clock.db_now);

      const [closedState] = await tx.$queryRaw<Array<{ has_closed: boolean }>>`
        SELECT EXISTS (
          SELECT 1
          FROM session_seats
          WHERE session_id = ${lockedOrder.session_id}::uuid
            AND sales_closed = true
        ) AS has_closed
      `;

      if (closedState.has_closed) {
        await expirePendingOrdersTx(tx, [lockedOrder.id], 'SESSION_SALES_CLOSED');
        return { kind: 'SALES_CLOSED' };
      }

      if (lockedOrder.expires_at.getTime() <= dbNow.getTime()) {
        await expirePendingOrdersTx(tx, [lockedOrder.id], 'RESERVATION_EXPIRED');
        return { kind: 'EXPIRED' };
      }

      const orderItems = await tx.orderItem.findMany({
        where: { orderId: lockedOrder.id },
        select: { sessionSeatId: true },
        orderBy: { sessionSeatId: 'asc' },
      });

      if (orderItems.length === 0) {
        throw new AppException(
          ERROR_CODES.ORDER_NOT_PAYABLE,
          'Order has no reserved seats',
          HttpStatus.CONFLICT,
        );
      }

      const seatIds = orderItems.map((item) => item.sessionSeatId);
      const lockedSeats = await tx.$queryRaw<
        Array<{
          id: string;
          status: SessionSeatStatus;
          reserved_order_id: string | null;
          sales_closed: boolean;
        }>
      >(
        Prisma.sql`
          SELECT id, status, reserved_order_id, sales_closed
          FROM session_seats
          WHERE id IN (${Prisma.join(seatIds.map((id) => Prisma.sql`${id}::uuid`))})
          ORDER BY id ASC
          FOR UPDATE
        `,
      );

      if (
        lockedSeats.length !== seatIds.length ||
        lockedSeats.some(
          (seat) =>
            seat.sales_closed ||
            seat.status !== SessionSeatStatus.RESERVED ||
            seat.reserved_order_id !== lockedOrder.id,
        )
      ) {
        throw new AppException(
          ERROR_CODES.ORDER_NOT_PAYABLE,
          'Reserved seats for this order are no longer held by the order',
          HttpStatus.CONFLICT,
        );
      }

      const totalAmount =
        typeof lockedOrder.total_amount === 'bigint'
          ? lockedOrder.total_amount
          : BigInt(lockedOrder.total_amount);

      const pendingPayment = await tx.payment.create({
        data: {
          orderId: lockedOrder.id,
          amount: totalAmount,
          status: PaymentStatus.PENDING,
          createdAt: dbNow,
        },
      });

      const chargeResult = await this.paymentProvider.charge({
        orderId: lockedOrder.id,
        amount: totalAmount,
        simulatedOutcome,
      });

      if (chargeResult.status === 'FAILED') {
        const failureReason = chargeResult.failureReason ?? 'PAYMENT_DECLINED';

        await tx.payment.update({
          where: { id: pendingPayment.id },
          data: {
            status: PaymentStatus.FAILED,
            failureReason,
          },
        });

        await tx.order.update({
          where: { id: lockedOrder.id },
          data: {
            status: OrderStatus.PAYMENT_FAILED,
          },
        });

        await tx.sessionSeat.updateMany({
          where: {
            id: { in: seatIds },
            reservedOrderId: lockedOrder.id,
            status: SessionSeatStatus.RESERVED,
          },
          data: {
            status: SessionSeatStatus.AVAILABLE,
            reservedOrderId: null,
            reservedUntil: null,
          },
        });

        return { kind: 'PAYMENT_FAILED', failureReason };
      }

      // SUCCESS: Persist stable orderPaidMessageId & paidAt BEFORE commit (outbox on payments).
      const orderPaidMessageId = randomUUID();
      const updatedPayment = await tx.payment.update({
        where: { id: pendingPayment.id },
        data: {
          status: PaymentStatus.SUCCESS,
          transactionRef: chargeResult.transactionRef ?? `MOCK-${randomUUID()}`,
          paidAt: dbNow,
          orderPaidMessageId,
          orderPaidPublishedAt: null,
          orderPaidPublishAttempts: 0,
          orderPaidNextPublishAt: dbNow,
          orderPaidLastError: null,
        },
      });

      const updatedOrder = await tx.order.update({
        where: { id: lockedOrder.id },
        data: {
          status: OrderStatus.PAID,
        },
      });

      const soldUpdate = await tx.sessionSeat.updateMany({
        where: {
          id: { in: seatIds },
          reservedOrderId: lockedOrder.id,
          status: SessionSeatStatus.RESERVED,
          salesClosed: false,
        },
        data: {
          status: SessionSeatStatus.SOLD,
          reservedOrderId: null,
          reservedUntil: null,
        },
      });

      if (soldUpdate.count !== seatIds.length) {
        throw new AppException(
          ERROR_CODES.ORDER_NOT_PAYABLE,
          'Unable to finalize seat sale for this order',
          HttpStatus.CONFLICT,
        );
      }

      return {
        kind: 'PAID',
        order: updatedOrder,
        payment: updatedPayment,
      };
    });

    if (txOutcome.kind === 'SALES_CLOSED') {
      throw new AppException(
        ERROR_CODES.SESSION_SALES_CLOSED,
        'Ticket sales for this session have closed; order has been expired and seats released',
        HttpStatus.CONFLICT,
      );
    }

    if (txOutcome.kind === 'EXPIRED') {
      throw new AppException(
        ERROR_CODES.ORDER_EXPIRED,
        'Reservation expired before payment completed; please create a new order',
        HttpStatus.CONFLICT,
      );
    }

    if (txOutcome.kind === 'PAYMENT_FAILED') {
      throw new AppException(
        ERROR_CODES.PAYMENT_FAILED,
        'Payment failed; reserved seats have been released. Create a new order to retry.',
        HttpStatus.PAYMENT_REQUIRED,
        { reason: txOutcome.failureReason },
      );
    }

    // Best-effort post-commit publish nudge; never fails the committed payment response.
    void this.orderPaidPublisher.publishPendingBatch().catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Post-commit OrderPaid publish attempt deferred: ${redactSensitiveText(msg)}`,
      );
    });

    return {
      order: {
        id: txOutcome.order.id,
        tenantId: txOutcome.order.tenantId,
        userId: txOutcome.order.userId,
        sessionId: txOutcome.order.sessionId,
        eventId: txOutcome.order.eventId,
        eventTitle: txOutcome.order.eventTitle,
        eventCategory: txOutcome.order.eventCategory,
        totalAmount: formatBigInt(txOutcome.order.totalAmount),
        status: txOutcome.order.status,
        expiresAt: txOutcome.order.expiresAt.toISOString(),
      },
      payment: {
        id: txOutcome.payment.id,
        amount: formatBigInt(txOutcome.payment.amount),
        status: txOutcome.payment.status,
        transactionRef: txOutcome.payment.transactionRef,
        paidAt: txOutcome.payment.paidAt ? txOutcome.payment.paidAt.toISOString() : null,
        orderPaidMessageId: txOutcome.payment.orderPaidMessageId,
      },
    };
  }

  private assertOrderStatusIsPayable(status: OrderStatus): void {
    if (status === OrderStatus.PAID) {
      throw new AppException(
        ERROR_CODES.ORDER_ALREADY_PAID,
        'Order has already been paid',
        HttpStatus.CONFLICT,
      );
    }
    if (status === OrderStatus.PAYMENT_FAILED) {
      throw new AppException(
        ERROR_CODES.ORDER_PAYMENT_FAILED,
        'Payment previously failed for this order; please create a new order to retry',
        HttpStatus.CONFLICT,
      );
    }
    if (status === OrderStatus.EXPIRED) {
      throw new AppException(
        ERROR_CODES.ORDER_EXPIRED,
        'Order reservation has expired; please create a new order',
        HttpStatus.CONFLICT,
      );
    }
  }
}

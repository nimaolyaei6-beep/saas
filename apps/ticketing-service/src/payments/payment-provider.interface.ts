import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export type MockPaymentOutcome = 'SUCCESS' | 'FAIL';

export interface PaymentChargeRequest {
  orderId: string;
  amount: bigint;
  simulatedOutcome?: MockPaymentOutcome;
}

export interface PaymentChargeResult {
  status: 'SUCCESS' | 'FAILED';
  transactionRef?: string;
  failureReason?: string;
}

export interface PaymentProvider {
  charge(request: PaymentChargeRequest): Promise<PaymentChargeResult>;
}

/**
 * Deterministic in-process mock payment provider.
 * Supports simulated outcomes only when explicitly passed (disabled by controller
 * in production). Never performs external network calls.
 */
@Injectable()
export class MockPaymentProvider implements PaymentProvider {
  async charge(request: PaymentChargeRequest): Promise<PaymentChargeResult> {
    if (request.simulatedOutcome === 'FAIL') {
      return {
        status: 'FAILED',
        failureReason: 'MOCK_PAYMENT_DECLINED',
      };
    }

    return {
      status: 'SUCCESS',
      transactionRef: `MOCK-${randomUUID()}`,
    };
  }
}

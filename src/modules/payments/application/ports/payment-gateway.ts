import type { Money } from '../../../../shared/domain/money';

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');

export interface ChargeRequest {
  /** Idempotency key sent to the provider: the same key never charges twice. */
  providerReference: string;
  orderId: string;
  amount: Money;
  /** Client-supplied reference; the simulator reads FAIL / TIMEOUT markers from it. */
  customerReference: string | null;
}

export type ChargeOutcome =
  | { kind: 'SUCCEEDED'; transactionId: string }
  | { kind: 'DECLINED'; reason: string }
  /** Timeout or ambiguous failure: the charge may or may not have happened. */
  | { kind: 'UNKNOWN' };

export type LookupOutcome =
  | { kind: 'SUCCEEDED'; transactionId: string }
  | { kind: 'DECLINED'; reason: string }
  | { kind: 'PENDING' }
  | { kind: 'NOT_FOUND' };

export interface RefundRequest {
  providerReference: string;
  amount: Money;
}

/**
 * Adapter boundary to the (simulated) payment provider. Network errors must be mapped
 * to `UNKNOWN`, never to a failure, so an uncertain charge is never repeated.
 */
export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeOutcome>;
  lookup(providerReference: string): Promise<LookupOutcome>;
  /** Idempotent per providerReference. */
  refund(request: RefundRequest): Promise<{ refundReference: string }>;
}

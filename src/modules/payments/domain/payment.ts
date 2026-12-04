import type { Money } from '../../../shared/domain/money';
import type { PaymentStatus } from './payment-status';

export interface PaymentSnapshot {
  readonly id: string;
  readonly orderId: string;
  readonly status: PaymentStatus;
  readonly amount: Money;
  readonly providerReference: string;
  readonly providerTransactionId: string | null;
  readonly attempts: number;
  readonly failureReason: string | null;
  readonly succeededAt: Date | null;
  readonly refundedAt: Date | null;
  readonly refundReference: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** One stable idempotency key per charge attempt; a retry after a decline gets a new one. */
export function buildProviderReference(orderId: string, attempt: number): string {
  return `pay_${orderId}_${attempt}`;
}

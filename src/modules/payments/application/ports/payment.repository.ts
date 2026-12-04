import type { Money } from '../../../../shared/domain/money';
import type { PaymentSnapshot } from '../../domain/payment';
import type { PaymentStatus } from '../../domain/payment-status';

export interface PaymentRepository {
  /** INSERT ... ON CONFLICT (order_id) DO NOTHING, then returns the existing row. */
  createPendingIfAbsent(input: {
    orderId: string;
    amount: Money;
    providerReference: string;
  }): Promise<PaymentSnapshot>;
  findByOrderId(orderId: string): Promise<PaymentSnapshot | null>;
  /** SELECT ... FOR UPDATE on the payment row. */
  lockByOrderId(orderId: string): Promise<PaymentSnapshot | null>;
  /** Compare-and-set on status. Returns false when the payment was not in `from`. */
  transition(input: {
    paymentId: string;
    from: readonly PaymentStatus[];
    to: PaymentStatus;
    providerTransactionId?: string | null;
    failureReason?: string | null;
    refundReference?: string | null;
  }): Promise<boolean>;
  /** FAILED -> PENDING with a new provider reference and attempts + 1. */
  beginRetryAttempt(input: { paymentId: string; providerReference: string }): Promise<boolean>;
  findUnknownOlderThan(input: { olderThan: Date; limit: number }): Promise<PaymentSnapshot[]>;
}

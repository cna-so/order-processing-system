import type { OrderHeader, OrderItemSnapshot } from '../../modules/orders/domain/order';
import type { OrderItemStatus } from '../../modules/orders/domain/order-item-status';
import type { OrderStatus } from '../../modules/orders/domain/order-status';
import type { PaymentSnapshot } from '../../modules/payments/domain/payment';
import type { PaymentStatus } from '../../modules/payments/domain/payment-status';
import type { ProductType } from '../../modules/products/domain/product';
import { Money } from '../../shared/domain/money';

export interface OrderRow {
  id: string;
  customer_id: string;
  status: string;
  currency: string;
  total_minor: bigint;
  payment_reference: string | null;
  cancel_requested: boolean;
  version: number;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

export interface ItemRow {
  id: string;
  order_id: string;
  product_id: string;
  product_name: string;
  product_type: string;
  quantity: number;
  unit_price_minor: bigint;
  line_total_minor: bigint;
  status: string;
  attempts: number;
  fencing_token: bigint;
  locked_by: string | null;
  lease_expires_at: Date | null;
  next_attempt_at: Date | null;
  last_error: string | null;
  completed_at: Date | null;
  currency: string;
}

export interface PaymentRow {
  id: string;
  order_id: string;
  status: string;
  amount_minor: bigint;
  currency: string;
  provider_reference: string;
  provider_transaction_id: string | null;
  attempts: number;
  failure_reason: string | null;
  succeeded_at: Date | null;
  refunded_at: Date | null;
  refund_reference: string | null;
  created_at: Date;
  updated_at: Date;
}

export function toOrderHeader(row: OrderRow): OrderHeader {
  return {
    id: row.id,
    customerId: row.customer_id,
    status: row.status as OrderStatus,
    total: Money.of(row.total_minor, row.currency),
    paymentReference: row.payment_reference,
    cancelRequested: row.cancel_requested,
    version: row.version,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

export function toItemSnapshot(row: ItemRow): OrderItemSnapshot {
  return {
    id: row.id,
    orderId: row.order_id,
    productId: row.product_id,
    productName: row.product_name,
    productType: row.product_type as ProductType,
    quantity: row.quantity,
    unitPrice: Money.of(row.unit_price_minor, row.currency),
    lineTotal: Money.of(row.line_total_minor, row.currency),
    status: row.status as OrderItemStatus,
    attempts: row.attempts,
    fencingToken: row.fencing_token,
    lockedBy: row.locked_by,
    leaseExpiresAt: row.lease_expires_at,
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    completedAt: row.completed_at,
  };
}

export function toPaymentSnapshot(row: PaymentRow): PaymentSnapshot {
  return {
    id: row.id,
    orderId: row.order_id,
    status: row.status as PaymentStatus,
    amount: Money.of(row.amount_minor, row.currency),
    providerReference: row.provider_reference,
    providerTransactionId: row.provider_transaction_id,
    attempts: row.attempts,
    failureReason: row.failure_reason,
    succeededAt: row.succeeded_at,
    refundedAt: row.refunded_at,
    refundReference: row.refund_reference,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

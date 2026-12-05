import type { OrderHeader, OrderItemSnapshot } from './order';
import { ItemNotRetryableError, OrderNotRetryableError } from './order.errors';
import type { OrderStatus } from './order-status';

type RetryOrderView = Pick<OrderHeader, 'id' | 'status' | 'cancelRequested'>;
type RetryItemView = Pick<OrderItemSnapshot, 'id' | 'status'>;

const RETRYABLE_ORDER: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'PAYMENT_FAILED',
  'FAILED',
  'PARTIALLY_FULFILLED',
]);

const ITEM_RETRY_ORDER_STATES: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'FAILED',
  'PARTIALLY_FULFILLED',
]);

export function assertOrderRetryable(order: RetryOrderView): void {
  if (order.cancelRequested) {
    throw new OrderNotRetryableError(order.id, order.status, 'cancellation was requested');
  }
  if (!RETRYABLE_ORDER.has(order.status)) {
    throw new OrderNotRetryableError(
      order.id,
      order.status,
      `status ${order.status} is not retryable`,
    );
  }
}

export function assertItemRetryable(item: RetryItemView, order: RetryOrderView): void {
  if (order.cancelRequested) {
    throw new ItemNotRetryableError(item.id, item.status, 'order cancellation was requested');
  }
  if (item.status !== 'FAILED') {
    throw new ItemNotRetryableError(item.id, item.status, 'only FAILED items can be retried');
  }
  if (!ITEM_RETRY_ORDER_STATES.has(order.status)) {
    throw new ItemNotRetryableError(item.id, item.status, `order is ${order.status}`);
  }
}

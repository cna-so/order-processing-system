import type { OrderItemStatus } from './order-item-status';
import type { OrderStatus } from './order-status';
import { InvalidOrderError } from './order.errors';

const AGGREGATABLE: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'PAID',
  'FULFILLING',
  'PARTIALLY_FULFILLED',
  'FAILED',
]);

export interface AggregationInput {
  current: OrderStatus;
  cancelRequested: boolean;
  items: readonly OrderItemStatus[];
}

/**
 * Derives the order status from its items. Every item is "required": the order is
 * COMPLETED only when all items are COMPLETED. Orders outside the fulfillment phase
 * are returned unchanged. Callers must skip the write when the result equals `current`.
 */
export function aggregateOrderStatus(input: AggregationInput): OrderStatus {
  const { current, cancelRequested, items } = input;
  if (!AGGREGATABLE.has(current)) return current;
  if (items.length === 0) {
    throw new InvalidOrderError('EMPTY_ORDER', 'Cannot aggregate status of an order without items');
  }

  if (items.some((s) => s === 'PENDING' || s === 'PROCESSING')) return 'FULFILLING';

  if (items.every((s) => s === 'CANCELLED' || s === 'COMPENSATED')) return 'CANCELLED';
  if (items.every((s) => s === 'COMPLETED')) return 'COMPLETED';

  // Cancellation in progress: completed items still need compensation, keep the status.
  if (cancelRequested) return current;

  return items.some((s) => s === 'COMPLETED') ? 'PARTIALLY_FULFILLED' : 'FAILED';
}

export function needsCompensation(
  cancelRequested: boolean,
  items: readonly OrderItemStatus[],
): boolean {
  return cancelRequested && items.some((s) => s === 'COMPLETED');
}

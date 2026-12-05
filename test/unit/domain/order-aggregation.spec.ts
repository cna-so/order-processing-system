import {
  aggregateOrderStatus,
  needsCompensation,
} from '../../../src/modules/orders/domain/order-aggregation';
import type { OrderItemStatus } from '../../../src/modules/orders/domain/order-item-status';
import type { OrderStatus } from '../../../src/modules/orders/domain/order-status';

const agg = (
  current: OrderStatus,
  items: OrderItemStatus[],
  cancelRequested = false,
): OrderStatus => aggregateOrderStatus({ current, cancelRequested, items });

describe('aggregateOrderStatus', () => {
  it('completes only when every item is completed', () => {
    expect(agg('FULFILLING', ['COMPLETED', 'COMPLETED'])).toBe('COMPLETED');
    expect(agg('FULFILLING', ['COMPLETED', 'PROCESSING'])).toBe('FULFILLING');
  });

  it('starts fulfilling when items are pending', () => {
    expect(agg('PAID', ['PENDING', 'PENDING'])).toBe('FULFILLING');
  });

  it('reports partial fulfillment when one item failed after others succeeded', () => {
    expect(agg('FULFILLING', ['COMPLETED', 'FAILED'])).toBe('PARTIALLY_FULFILLED');
  });

  it('fails the order when no item succeeded', () => {
    expect(agg('FULFILLING', ['FAILED', 'FAILED'])).toBe('FAILED');
  });

  it('returns to FULFILLING when a failed item is retried', () => {
    expect(agg('PARTIALLY_FULFILLED', ['COMPLETED', 'PENDING'])).toBe('FULFILLING');
    expect(agg('FAILED', ['PENDING'])).toBe('FULFILLING');
  });

  it('keeps the status while completed items still await compensation', () => {
    expect(agg('FULFILLING', ['COMPLETED', 'CANCELLED'], true)).toBe('FULFILLING');
  });

  it('cancels once every item is cancelled or compensated', () => {
    expect(agg('FULFILLING', ['COMPENSATED', 'CANCELLED'], true)).toBe('CANCELLED');
  });

  it('leaves orders outside the fulfillment phase unchanged', () => {
    expect(agg('PENDING', ['PENDING'])).toBe('PENDING');
    expect(agg('PAYMENT_PROCESSING', ['PENDING'])).toBe('PAYMENT_PROCESSING');
    expect(agg('CANCELLED', ['COMPENSATED'])).toBe('CANCELLED');
    expect(agg('COMPLETED', ['COMPLETED'])).toBe('COMPLETED');
  });

  it('rejects an order without items', () => {
    expect(() => agg('FULFILLING', [])).toThrow();
  });
});

describe('needsCompensation', () => {
  it('requires a cancel request and at least one completed item', () => {
    expect(needsCompensation(true, ['COMPLETED', 'FAILED'])).toBe(true);
    expect(needsCompensation(true, ['FAILED'])).toBe(false);
    expect(needsCompensation(false, ['COMPLETED'])).toBe(false);
  });
});

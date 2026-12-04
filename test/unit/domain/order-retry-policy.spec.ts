import {
  assertItemRetryable,
  assertOrderRetryable,
} from '../../../src/modules/orders/domain/order-retry-policy';
import {
  ItemNotRetryableError,
  OrderNotRetryableError,
} from '../../../src/modules/orders/domain/order.errors';

describe('order retry policy', () => {
  it('allows retrying failed and partially fulfilled orders and failed payments', () => {
    for (const status of ['PAYMENT_FAILED', 'FAILED', 'PARTIALLY_FULFILLED'] as const) {
      expect(() => assertOrderRetryable({ id: 'o', status, cancelRequested: false })).not.toThrow();
    }
  });

  it('rejects completed, in-progress and unknown-payment orders', () => {
    for (const status of ['COMPLETED', 'FULFILLING', 'PAYMENT_UNKNOWN', 'CANCELLED'] as const) {
      expect(() => assertOrderRetryable({ id: 'o', status, cancelRequested: false })).toThrow(
        OrderNotRetryableError,
      );
    }
  });

  it('rejects retry once cancellation was requested', () => {
    expect(() =>
      assertOrderRetryable({ id: 'o', status: 'FAILED', cancelRequested: true }),
    ).toThrow(OrderNotRetryableError);
  });

  it('retries only FAILED items of FAILED or PARTIALLY_FULFILLED orders', () => {
    const order = { id: 'o', status: 'PARTIALLY_FULFILLED', cancelRequested: false } as const;
    expect(() => assertItemRetryable({ id: 'i', status: 'FAILED' }, order)).not.toThrow();
    expect(() => assertItemRetryable({ id: 'i', status: 'COMPLETED' }, order)).toThrow(
      ItemNotRetryableError,
    );
    expect(() =>
      assertItemRetryable(
        { id: 'i', status: 'FAILED' },
        { id: 'o', status: 'PAYMENT_FAILED', cancelRequested: false },
      ),
    ).toThrow(ItemNotRetryableError);
  });
});

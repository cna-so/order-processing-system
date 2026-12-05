import { InvalidTransitionError } from '../../../src/shared/domain/state-machine';
import { ORDER_ITEM_STATE_MACHINE } from '../../../src/modules/orders/domain/order-item-status';
import {
  ORDER_STATE_MACHINE,
  planCancellation,
} from '../../../src/modules/orders/domain/order-status';
import { PAYMENT_STATE_MACHINE } from '../../../src/modules/payments/domain/payment-status';

describe('order state machine', () => {
  it('allows the happy path', () => {
    expect(ORDER_STATE_MACHINE.can('PENDING', 'PAYMENT_PROCESSING')).toBe(true);
    expect(ORDER_STATE_MACHINE.can('PAYMENT_PROCESSING', 'PAID')).toBe(true);
    expect(ORDER_STATE_MACHINE.can('PAID', 'FULFILLING')).toBe(true);
    expect(ORDER_STATE_MACHINE.can('FULFILLING', 'COMPLETED')).toBe(true);
  });

  it('treats COMPLETED and CANCELLED as terminal', () => {
    expect(ORDER_STATE_MACHINE.isTerminal('COMPLETED')).toBe(true);
    expect(ORDER_STATE_MACHINE.isTerminal('CANCELLED')).toBe(true);
  });

  it('never cancels an order while a charge is in flight or unknown', () => {
    expect(ORDER_STATE_MACHINE.can('PAYMENT_PROCESSING', 'CANCELLED')).toBe(false);
    expect(ORDER_STATE_MACHINE.can('PAYMENT_UNKNOWN', 'CANCELLED')).toBe(false);
  });

  it('throws InvalidTransitionError for illegal edges', () => {
    expect(() => ORDER_STATE_MACHINE.assert('COMPLETED', 'FULFILLING')).toThrow(
      InvalidTransitionError,
    );
  });

  it('lists the source states of a target', () => {
    const sources = ORDER_STATE_MACHINE.sourcesOf('PAID');
    expect(sources).toHaveLength(2);
    expect(sources).toEqual(expect.arrayContaining(['PAYMENT_PROCESSING', 'PAYMENT_UNKNOWN']));
  });

  it('plans cancellation by status', () => {
    expect(planCancellation('PENDING')).toBe('CANCEL_NOW');
    expect(planCancellation('PAYMENT_FAILED')).toBe('CANCEL_NOW');
    expect(planCancellation('PAID')).toBe('DEFER_TO_WORKFLOW');
    expect(planCancellation('PAYMENT_UNKNOWN')).toBe('DEFER_TO_WORKFLOW');
    expect(planCancellation('COMPLETED')).toBe('REJECT');
    expect(planCancellation('CANCELLED')).toBe('REJECT');
  });
});

describe('order item state machine', () => {
  it('allows a released or expired claim to return to PENDING', () => {
    expect(ORDER_ITEM_STATE_MACHINE.can('PROCESSING', 'PENDING')).toBe(true);
  });

  it('does not let a completed item restart, only be compensated', () => {
    expect(ORDER_ITEM_STATE_MACHINE.can('COMPLETED', 'PENDING')).toBe(false);
    expect(ORDER_ITEM_STATE_MACHINE.can('COMPLETED', 'COMPENSATED')).toBe(true);
  });

  it('allows retrying a failed item', () => {
    expect(ORDER_ITEM_STATE_MACHINE.can('FAILED', 'PENDING')).toBe(true);
  });
});

describe('payment state machine', () => {
  it('resolves UNKNOWN only through reconciliation outcomes', () => {
    expect(PAYMENT_STATE_MACHINE.can('UNKNOWN', 'SUCCEEDED')).toBe(true);
    expect(PAYMENT_STATE_MACHINE.can('UNKNOWN', 'FAILED')).toBe(true);
    expect(PAYMENT_STATE_MACHINE.can('UNKNOWN', 'PENDING')).toBe(false);
  });

  it('allows a new attempt only after a definite failure', () => {
    expect(PAYMENT_STATE_MACHINE.can('FAILED', 'PENDING')).toBe(true);
    expect(PAYMENT_STATE_MACHINE.can('SUCCEEDED', 'PENDING')).toBe(false);
    expect(PAYMENT_STATE_MACHINE.can('SUCCEEDED', 'FAILED')).toBe(false);
  });

  it('treats REFUNDED as terminal', () => {
    expect(PAYMENT_STATE_MACHINE.isTerminal('REFUNDED')).toBe(true);
  });
});

import { StateMachine } from '../../../shared/domain/state-machine';

export const ORDER_STATUSES = [
  'PENDING',
  'PAYMENT_PROCESSING',
  'PAYMENT_UNKNOWN',
  'PAID',
  'FULFILLING',
  'COMPLETED',
  'PARTIALLY_FULFILLED',
  'PAYMENT_FAILED',
  'FAILED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * There is deliberately no edge from PAYMENT_PROCESSING / PAYMENT_UNKNOWN to CANCELLED:
 * an in-flight charge must be resolved first, then compensated if cancellation was requested.
 */
export const ORDER_STATE_MACHINE = new StateMachine<OrderStatus>('Order', {
  PENDING: ['PAYMENT_PROCESSING', 'CANCELLED'],
  PAYMENT_PROCESSING: ['PAID', 'PAYMENT_FAILED', 'PAYMENT_UNKNOWN'],
  PAYMENT_UNKNOWN: ['PAID', 'PAYMENT_FAILED'],
  PAID: ['FULFILLING', 'CANCELLED'],
  FULFILLING: ['COMPLETED', 'PARTIALLY_FULFILLED', 'FAILED', 'CANCELLED'],
  PARTIALLY_FULFILLED: ['FULFILLING', 'CANCELLED'],
  FAILED: ['FULFILLING', 'CANCELLED'],
  PAYMENT_FAILED: ['PAYMENT_PROCESSING', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
});

export type CancellationPlan = 'CANCEL_NOW' | 'DEFER_TO_WORKFLOW' | 'REJECT';

/**
 * CANCEL_NOW: nothing was charged or done, flip the state directly.
 * DEFER_TO_WORKFLOW: set cancel_requested; compensation resolves it safely.
 * REJECT: already finished (refunds after completion are out of scope).
 */
export function planCancellation(status: OrderStatus): CancellationPlan {
  switch (status) {
    case 'PENDING':
    case 'PAYMENT_FAILED':
      return 'CANCEL_NOW';
    case 'COMPLETED':
    case 'CANCELLED':
      return 'REJECT';
    default:
      return 'DEFER_TO_WORKFLOW';
  }
}

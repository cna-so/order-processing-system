import { StateMachine } from '../../../shared/domain/state-machine';

export const PAYMENT_STATUSES = ['PENDING', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'REFUNDED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * UNKNOWN can only be resolved by looking the charge up (SUCCEEDED / FAILED);
 * there is no UNKNOWN -> PENDING edge, so an unknown outcome is never charged again.
 */
export const PAYMENT_STATE_MACHINE = new StateMachine<PaymentStatus>('Payment', {
  PENDING: ['SUCCEEDED', 'FAILED', 'UNKNOWN'],
  UNKNOWN: ['SUCCEEDED', 'FAILED'],
  FAILED: ['PENDING'],
  SUCCEEDED: ['REFUNDED'],
  REFUNDED: [],
});

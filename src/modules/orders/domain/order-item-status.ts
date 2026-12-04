import { StateMachine } from '../../../shared/domain/state-machine';

export const ORDER_ITEM_STATUSES = [
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'COMPENSATED',
] as const;
export type OrderItemStatus = (typeof ORDER_ITEM_STATUSES)[number];

export const ORDER_ITEM_STATE_MACHINE = new StateMachine<OrderItemStatus>('OrderItem', {
  PENDING: ['PROCESSING', 'CANCELLED'],
  // PROCESSING -> PENDING covers a released claim and an expired lease.
  PROCESSING: ['COMPLETED', 'FAILED', 'PENDING'],
  COMPLETED: ['COMPENSATED'],
  FAILED: ['PENDING', 'CANCELLED'],
  CANCELLED: [],
  COMPENSATED: [],
});

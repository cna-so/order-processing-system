import { MESSAGE_TYPES } from '../../modules/messaging/contracts/message-types';

export const EXCHANGES = {
  events: 'orders.events',
  dlx: 'orders.dlx',
} as const;

/** Routing keys are the message types; the contracts module is the single source. */
export const ROUTING_KEYS = MESSAGE_TYPES;

export const QUEUES = {
  PAYMENT_PROCESS: 'payment.process',
  PAYMENT_RECONCILE: 'payment.reconcile',
  FULFILLMENT_PROCESS: 'fulfillment.process',
  COMPENSATION_PROCESS: 'compensation.process',
} as const;

export interface QueueDefinition {
  name: string;
  bindings: readonly string[];
}

export const QUEUE_DEFINITIONS: readonly QueueDefinition[] = [
  { name: QUEUES.PAYMENT_PROCESS, bindings: [ROUTING_KEYS.ORDER_CREATED] },
  { name: QUEUES.PAYMENT_RECONCILE, bindings: [ROUTING_KEYS.PAYMENT_UNKNOWN] },
  {
    name: QUEUES.FULFILLMENT_PROCESS,
    bindings: [ROUTING_KEYS.PAYMENT_SUCCEEDED, ROUTING_KEYS.ITEM_PROCESS_REQUESTED],
  },
  {
    name: QUEUES.COMPENSATION_PROCESS,
    bindings: [ROUTING_KEYS.ORDER_COMPENSATION_REQUESTED],
  },
];

export const RETRY_DELAYS_MS: readonly number[] = [5_000, 30_000, 120_000];

export const retryQueueName = (queue: string, delayMs: number): string =>
  `${queue}.retry.${delayMs}`;

export const dlqName = (queue: string): string => `${queue}.dlq`;

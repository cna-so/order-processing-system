export const EXCHANGES = {
  events: 'orders.events',
  dlx: 'orders.dlx',
} as const;

export const ROUTING_KEYS = {
  ORDER_CREATED: 'order.created',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  PAYMENT_UNKNOWN: 'payment.unknown',
  ITEM_RETRY_REQUESTED: 'item.retry_requested',
  ORDER_COMPENSATION_REQUESTED: 'order.compensation_requested',
} as const;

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
    bindings: [ROUTING_KEYS.PAYMENT_SUCCEEDED, ROUTING_KEYS.ITEM_RETRY_REQUESTED],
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

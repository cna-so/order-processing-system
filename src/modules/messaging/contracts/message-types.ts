export const MESSAGE_TYPES = {
  ORDER_CREATED: 'order.created',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  PAYMENT_UNKNOWN: 'payment.unknown',
  ITEM_PROCESS_REQUESTED: 'item.process_requested',
  ORDER_COMPENSATION_REQUESTED: 'order.compensation_requested',
} as const;

export type MessageType = (typeof MESSAGE_TYPES)[keyof typeof MESSAGE_TYPES];

export interface MessagePayloads {
  'order.created': { orderId: string };
  'payment.succeeded': { orderId: string };
  'payment.unknown': { orderId: string; paymentId: string };
  'item.process_requested': { orderId: string; itemId: string };
  'order.compensation_requested': { orderId: string; reason: string };
}

export const AGGREGATE_TYPE_ORDER = 'order';

export interface NewOutboxMessage<T extends MessageType = MessageType> {
  aggregateId: string;
  type: T;
  payload: MessagePayloads[T];
  correlationId: string;
  /** Delays publication (used for scheduled reconciliation and retries). */
  availableAt?: Date;
}

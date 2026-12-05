import type { TransactionContext } from '../../../shared/application/transaction-context';
import { ORDER_EVENT_TYPES, type OrderEventType } from '../../events/domain/order-event';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';
import { aggregateOrderStatus } from '../domain/order-aggregation';
import type { OrderStatus } from '../domain/order-status';
import { OrderNotFoundError } from '../domain/order.errors';

const EVENT_FOR_STATUS: Partial<Record<OrderStatus, OrderEventType>> = {
  COMPLETED: ORDER_EVENT_TYPES.ORDER_COMPLETED,
  PARTIALLY_FULFILLED: ORDER_EVENT_TYPES.ORDER_PARTIALLY_FULFILLED,
  FAILED: ORDER_EVENT_TYPES.ORDER_FAILED,
};

const POST_PAYMENT: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'PAID',
  'FULFILLING',
  'PARTIALLY_FULFILLED',
  'FAILED',
]);

export async function refreshOrderStatus(
  tx: TransactionContext,
  orderId: string,
  correlationId: string,
): Promise<OrderStatus> {
  const order = await tx.orders.lockHeader(orderId);
  if (!order) throw new OrderNotFoundError(orderId);

  const items = await tx.orders.findItems(orderId);
  const statuses = items.map((item) => item.status);
  const next = aggregateOrderStatus({
    current: order.status,
    cancelRequested: order.cancelRequested,
    items: statuses,
  });

  if (next !== order.status && next !== 'CANCELLED') {
    const failureReason =
      next === 'FAILED' || next === 'PARTIALLY_FULFILLED'
        ? (items.find((item) => item.status === 'FAILED')?.lastError ?? 'One or more items failed')
        : undefined;
    const moved = await tx.orders.transition({
      orderId,
      to: next,
      from: [order.status],
      ...(failureReason !== undefined ? { failureReason } : {}),
    });
    if (!moved) throw new Error(`Order ${orderId} could not move ${order.status} -> ${next}`);

    const type = EVENT_FOR_STATUS[next];
    if (type) {
      const counts: Record<string, number> = {};
      for (const status of statuses) counts[status] = (counts[status] ?? 0) + 1;
      await tx.events.append({
        orderId,
        type,
        data: { itemStatuses: counts },
        correlationId,
        actor: 'order-status',
      });
    }
  }

  const settled = statuses.every((status) => status !== 'PENDING' && status !== 'PROCESSING');
  if (order.cancelRequested && settled && POST_PAYMENT.has(order.status)) {
    await tx.outbox.enqueue({
      aggregateId: orderId,
      type: MESSAGE_TYPES.ORDER_COMPENSATION_REQUESTED,
      payload: { orderId, reason: 'Cancellation requested; completed work must be compensated' },
      correlationId,
    });
  }
  return next === 'CANCELLED' ? order.status : next;
}

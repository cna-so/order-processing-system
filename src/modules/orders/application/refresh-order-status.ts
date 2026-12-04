import type { TransactionContext } from '../../../shared/application/transaction-context';
import { ORDER_EVENT_TYPES, type OrderEventType } from '../../events/domain/order-event';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';
import { aggregateOrderStatus, needsCompensation } from '../domain/order-aggregation';
import type { OrderStatus } from '../domain/order-status';
import { OrderNotFoundError } from '../domain/order.errors';

const EVENT_FOR_STATUS: Partial<Record<OrderStatus, OrderEventType>> = {
  COMPLETED: ORDER_EVENT_TYPES.ORDER_COMPLETED,
  PARTIALLY_FULFILLED: ORDER_EVENT_TYPES.ORDER_PARTIALLY_FULFILLED,
  FAILED: ORDER_EVENT_TYPES.ORDER_FAILED,
  CANCELLED: ORDER_EVENT_TYPES.ORDER_CANCELLED,
};

/**
 * Recomputes the order status from its items inside the caller's transaction. The order row
 * is locked first, which serialises aggregation per order: two items finishing at the same
 * moment cannot both read a stale "one item still running" picture.
 */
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

  if (next !== order.status) {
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

  // Cancellation requested and nothing is running any more: completed items need compensation.
  const settled = statuses.every((status) => status !== 'PENDING' && status !== 'PROCESSING');
  if (settled && needsCompensation(order.cancelRequested, statuses)) {
    await tx.outbox.enqueue({
      aggregateId: orderId,
      type: MESSAGE_TYPES.ORDER_COMPENSATION_REQUESTED,
      payload: { orderId, reason: 'Cancellation requested; completed items must be compensated' },
      correlationId,
    });
  }
  return next;
}

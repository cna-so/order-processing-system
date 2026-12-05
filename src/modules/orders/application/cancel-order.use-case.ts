import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { ORDER_EVENT_TYPES } from '../../events/domain/order-event';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';
import type { OrderHeader } from '../domain/order';
import { planCancellation } from '../domain/order-status';
import { CancellationNotAllowedError, OrderNotFoundError } from '../domain/order.errors';
import { refreshOrderStatus } from './refresh-order-status';

export type CancelOutcome = 'CANCELLED' | 'CANCELLATION_REQUESTED';

@Injectable()
export class CancelOrderUseCase {
  constructor(@Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork) {}

  execute(input: {
    orderId: string;
    correlationId: string;
  }): Promise<{ order: OrderHeader; outcome: CancelOutcome }> {
    const { orderId, correlationId } = input;
    return this.uow.run(async (tx) => {
      const order = await tx.orders.lockHeader(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      const reload = async (): Promise<OrderHeader> => {
        const fresh = await tx.orders.findHeader(orderId);
        if (!fresh) throw new OrderNotFoundError(orderId);
        return fresh;
      };
      const base = { orderId, correlationId, actor: 'api' };

      if (order.status === 'CANCELLED') return { order, outcome: 'CANCELLED' as const };
      const plan = planCancellation(order.status);
      if (plan === 'REJECT') throw new CancellationNotAllowedError(orderId, order.status);

      if (plan === 'CANCEL_NOW') {
        await tx.items.cancelUnstarted(orderId);
        const moved = await tx.orders.transition({
          orderId,
          to: 'CANCELLED',
          from: [order.status],
        });
        if (!moved) throw new Error(`Order ${orderId} could not be cancelled from ${order.status}`);
        await tx.events.append({
          ...base,
          type: ORDER_EVENT_TYPES.CANCEL_REQUESTED,
          data: { status: order.status },
        });
        await tx.events.append({
          ...base,
          type: ORDER_EVENT_TYPES.ORDER_CANCELLED,
          data: { reason: 'Cancelled by request' },
        });
        return { order: await reload(), outcome: 'CANCELLED' as const };
      }

      if (order.cancelRequested) return { order, outcome: 'CANCELLATION_REQUESTED' as const };
      if (!(await tx.orders.markCancelRequested(orderId))) {
        throw new CancellationNotAllowedError(orderId, order.status);
      }
      await tx.events.append({
        ...base,
        type: ORDER_EVENT_TYPES.CANCEL_REQUESTED,
        data: { status: order.status },
      });

      switch (order.status) {
        case 'PAID':
          await tx.outbox.enqueue({
            aggregateId: orderId,
            type: MESSAGE_TYPES.ORDER_COMPENSATION_REQUESTED,
            payload: { orderId, reason: 'Cancellation requested after payment' },
            correlationId,
          });
          break;
        case 'FULFILLING':
        case 'PARTIALLY_FULFILLED':
        case 'FAILED':
          await tx.items.cancelUnstarted(orderId);
          await refreshOrderStatus(tx, orderId, correlationId);
          break;
        default:
          break;
      }
      return { order: await reload(), outcome: 'CANCELLATION_REQUESTED' as const };
    });
  }
}

import { Inject, Injectable } from '@nestjs/common';
import type { TransactionContext } from '../../../shared/application/transaction-context';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { ORDER_EVENT_TYPES } from '../../events/domain/order-event';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';
import { buildProviderReference } from '../../payments/domain/payment';
import type { OrderHeader } from '../domain/order';
import { assertItemRetryable, assertOrderRetryable } from '../domain/order-retry-policy';
import type { OrderStatus } from '../domain/order-status';
import {
  OrderItemNotFoundError,
  OrderNotFoundError,
  OrderNotRetryableError,
} from '../domain/order.errors';

export interface RetryResult {
  order: OrderHeader;
  retriedItemIds: string[];
  retriedPayment: boolean;
}

async function reload(tx: TransactionContext, orderId: string): Promise<OrderHeader> {
  const order = await tx.orders.findHeader(orderId);
  if (!order) throw new OrderNotFoundError(orderId);
  return order;
}

async function restartItems(
  tx: TransactionContext,
  input: { orderId: string; from: OrderStatus; itemIds: readonly string[]; correlationId: string },
): Promise<void> {
  const moved = await tx.orders.transition({
    orderId: input.orderId,
    to: 'FULFILLING',
    from: [input.from],
  });
  if (!moved) throw new Error(`Order ${input.orderId} could not move ${input.from} -> FULFILLING`);
  for (const itemId of input.itemIds) {
    await tx.events.append({
      orderId: input.orderId,
      orderItemId: itemId,
      type: ORDER_EVENT_TYPES.RETRY_SCHEDULED,
      data: { scope: 'item' },
      correlationId: input.correlationId,
      actor: 'api',
    });
    await tx.outbox.enqueue({
      aggregateId: input.orderId,
      type: MESSAGE_TYPES.ITEM_PROCESS_REQUESTED,
      payload: { orderId: input.orderId, itemId },
      correlationId: input.correlationId,
    });
  }
}

@Injectable()
export class RetryOrderUseCase {
  constructor(@Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork) {}

  execute(input: { orderId: string; correlationId: string }): Promise<RetryResult> {
    const { orderId, correlationId } = input;
    return this.uow.run(async (tx) => {
      const order = await tx.orders.lockHeader(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      assertOrderRetryable(order);

      if (order.status === 'PAYMENT_FAILED') {
        const payment = await tx.payments.lockByOrderId(orderId);
        if (!payment)
          throw new OrderNotRetryableError(orderId, order.status, 'there is no payment to retry');
        const attempt = payment.attempts + 1;
        const begun = await tx.payments.beginRetryAttempt({
          paymentId: payment.id,
          providerReference: buildProviderReference(orderId, attempt),
        });
        if (!begun)
          throw new OrderNotRetryableError(
            orderId,
            order.status,
            'the payment is not in a failed state',
          );
        const moved = await tx.orders.transition({
          orderId,
          to: 'PAYMENT_PROCESSING',
          from: ['PAYMENT_FAILED'],
        });
        if (!moved)
          throw new Error(`Order ${orderId} could not move PAYMENT_FAILED -> PAYMENT_PROCESSING`);
        await tx.events.append({
          orderId,
          type: ORDER_EVENT_TYPES.RETRY_SCHEDULED,
          data: { scope: 'payment', attempt },
          correlationId,
          actor: 'api',
        });
        await tx.outbox.enqueue({
          aggregateId: orderId,
          type: MESSAGE_TYPES.ORDER_CREATED,
          payload: { orderId },
          correlationId,
        });
        return { order: await reload(tx, orderId), retriedItemIds: [], retriedPayment: true };
      }

      const itemIds = await tx.items.resetFailedForRetry({ orderId });
      if (itemIds.length === 0)
        throw new OrderNotRetryableError(orderId, order.status, 'there are no failed items');
      await restartItems(tx, { orderId, from: order.status, itemIds, correlationId });
      return { order: await reload(tx, orderId), retriedItemIds: itemIds, retriedPayment: false };
    });
  }
}

@Injectable()
export class RetryItemUseCase {
  constructor(@Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork) {}

  execute(input: { orderId: string; itemId: string; correlationId: string }): Promise<RetryResult> {
    const { orderId, itemId, correlationId } = input;
    return this.uow.run(async (tx) => {
      const order = await tx.orders.lockHeader(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      const item = (await tx.orders.findItems(orderId)).find(
        (candidate) => candidate.id === itemId,
      );
      if (!item) throw new OrderItemNotFoundError(orderId, itemId);
      assertItemRetryable(item, order);

      const itemIds = await tx.items.resetFailedForRetry({ orderId, itemId });
      if (itemIds.length === 0)
        throw new OrderNotRetryableError(orderId, order.status, 'the item is no longer failed');
      await restartItems(tx, { orderId, from: order.status, itemIds, correlationId });
      return { order: await reload(tx, orderId), retriedItemIds: itemIds, retriedPayment: false };
    });
  }
}

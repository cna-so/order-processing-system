import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { NonRetryableError } from '../../../shared/errors/non-retryable.error';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';

export type StartFulfillmentResult = 'STARTED' | 'COMPENSATION_REQUESTED' | 'SKIPPED' | 'DUPLICATE';
export const START_FULFILLMENT_CONSUMER = 'fulfillment.start';

/**
 * Handles `payment.succeeded`: PAID -> FULFILLING and one `item.process_requested` message
 * per pending item, all in one transaction with the inbox record.
 */
@Injectable()
export class StartFulfillmentUseCase {
  constructor(@Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork) {}

  execute(input: {
    orderId: string;
    messageId: string;
    correlationId: string;
  }): Promise<StartFulfillmentResult> {
    return this.uow.run(async (tx) => {
      if (!(await tx.inbox.tryRecord(START_FULFILLMENT_CONSUMER, input.messageId)))
        return 'DUPLICATE';

      const order = await tx.orders.lockHeader(input.orderId);
      if (!order) throw new NonRetryableError(`Order ${input.orderId} not found`);
      if (order.status !== 'PAID') return 'SKIPPED';

      if (order.cancelRequested) {
        await tx.outbox.enqueue({
          aggregateId: order.id,
          type: MESSAGE_TYPES.ORDER_COMPENSATION_REQUESTED,
          payload: {
            orderId: order.id,
            reason: 'Cancellation requested before fulfillment started',
          },
          correlationId: input.correlationId,
        });
        return 'COMPENSATION_REQUESTED';
      }

      const moved = await tx.orders.transition({
        orderId: order.id,
        to: 'FULFILLING',
        from: ['PAID'],
      });
      if (!moved) return 'SKIPPED';

      const items = await tx.orders.findItems(order.id);
      for (const item of items) {
        if (item.status !== 'PENDING') continue;
        await tx.outbox.enqueue({
          aggregateId: order.id,
          type: MESSAGE_TYPES.ITEM_PROCESS_REQUESTED,
          payload: { orderId: order.id, itemId: item.id },
          correlationId: input.correlationId,
        });
      }
      return 'STARTED';
    });
  }
}

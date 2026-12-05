import { Injectable } from '@nestjs/common';
import type { TransactionContext } from '../../../../shared/application/transaction-context';
import { ORDER_EVENT_TYPES } from '../../../events/domain/order-event';
import { InvalidItemConfigurationError } from '../../domain/item-processing.errors';
import type {
  ItemProcessingContext,
  ItemProcessingEvent,
  ItemProcessor,
} from '../ports/item-processor';

/**
 * SUBSCRIPTION: activates or extends the customer's subscription by
 * `product.subscriptionDays * quantity`. The grant ledger (UNIQUE order_item_id) makes a
 * replay a no-op. The duration is read at fulfillment time; order items do not snapshot it.
 */
@Injectable()
export class SubscriptionItemProcessor implements ItemProcessor {
  readonly type = 'SUBSCRIPTION' as const;

  async process(
    tx: TransactionContext,
    { item, customerId, now }: ItemProcessingContext,
  ): Promise<ItemProcessingEvent[]> {
    const product = await tx.products.findById(item.productId);
    const days = product?.subscriptionDays ?? 0;
    if (days <= 0) {
      throw new InvalidItemConfigurationError(
        `Product ${item.productId} has no subscription duration`,
      );
    }

    const totalDays = days * item.quantity;
    const result = await tx.subscriptions.applyExtension({
      orderItemId: item.id,
      customerId,
      productId: item.productId,
      days: totalDays,
      now,
    });
    if (!result.created) return [];
    return [
      {
        type: ORDER_EVENT_TYPES.SUBSCRIPTION_ACTIVATED,
        data: {
          subscriptionId: result.subscriptionId,
          days: totalDays,
          periodStart: result.periodStart.toISOString(),
          periodEnd: result.periodEnd.toISOString(),
        },
      },
    ];
  }
}

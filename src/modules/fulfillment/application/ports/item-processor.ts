import type { TransactionContext } from '../../../../shared/application/transaction-context';
import type { OrderEventType } from '../../../events/domain/order-event';
import type { OrderItemSnapshot } from '../../../orders/domain/order';
import type { ProductType } from '../../../products/domain/product';

export const ITEM_PROCESSORS = Symbol('ITEM_PROCESSORS');

export interface ItemProcessingContext {
  item: OrderItemSnapshot;
  customerId: string;
  now: Date;
}

export interface ItemProcessingEvent {
  type: OrderEventType;
  data: Record<string, unknown>;
}

/**
 * One processor per product type. It runs inside the caller's transaction, so its effects
 * commit together with the item's COMPLETED status or not at all. Effects must be idempotent
 * (each repository call is keyed by order item) and the returned events describe only what
 * this call newly did.
 */
export interface ItemProcessor {
  readonly type: ProductType;
  process(tx: TransactionContext, context: ItemProcessingContext): Promise<ItemProcessingEvent[]>;
}

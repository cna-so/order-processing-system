import { Injectable } from '@nestjs/common';
import type { TransactionContext } from '../../../../shared/application/transaction-context';
import { ORDER_EVENT_TYPES } from '../../../events/domain/order-event';
import { InsufficientStockError } from '../../domain/item-processing.errors';
import type {
  ItemProcessingContext,
  ItemProcessingEvent,
  ItemProcessor,
} from '../ports/item-processor';

/** Derived from the item id, so a replay always produces the same tracking number. */
export function trackingNumberFor(orderItemId: string): string {
  return `TRK-${orderItemId.replace(/-/g, '').slice(0, 16).toUpperCase()}`;
}

/**
 * PHYSICAL: reserves stock, then creates the shipment. The reservation is one conditional
 * UPDATE (on_hand - reserved >= quantity); the CHECK constraints stay as the last line of
 * defence. When stock is insufficient the caller's transaction rolls back.
 */
@Injectable()
export class PhysicalItemProcessor implements ItemProcessor {
  readonly type = 'PHYSICAL' as const;

  async process(
    tx: TransactionContext,
    { item }: ItemProcessingContext,
  ): Promise<ItemProcessingEvent[]> {
    const reservation = await tx.inventory.reserve({
      orderItemId: item.id,
      productId: item.productId,
      quantity: item.quantity,
    });
    if (reservation === 'INSUFFICIENT_STOCK') {
      throw new InsufficientStockError(item.productId, item.quantity);
    }

    const shipment = await tx.shipments.create({
      orderItemId: item.id,
      orderId: item.orderId,
      trackingNumber: trackingNumberFor(item.id),
    });

    const events: ItemProcessingEvent[] = [];
    if (reservation === 'RESERVED') {
      events.push({
        type: ORDER_EVENT_TYPES.INVENTORY_RESERVED,
        data: { quantity: item.quantity },
      });
    }
    if (shipment.created) {
      events.push({
        type: ORDER_EVENT_TYPES.SHIPMENT_CREATED,
        data: { shipmentId: shipment.shipmentId, trackingNumber: trackingNumberFor(item.id) },
      });
    }
    return events;
  }
}

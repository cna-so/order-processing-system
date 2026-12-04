import type { EntitlementRepository } from '../../modules/fulfillment/application/ports/entitlement.repository';
import type { ShipmentRepository } from '../../modules/fulfillment/application/ports/shipment.repository';
import type { SubscriptionRepository } from '../../modules/fulfillment/application/ports/subscription.repository';
import type { OrderEventRepository } from '../../modules/events/application/ports/order-event.repository';
import type { InventoryRepository } from '../../modules/inventory/application/ports/inventory.repository';
import type { InboxRepository } from '../../modules/messaging/application/ports/inbox.repository';
import type { OutboxRepository } from '../../modules/messaging/application/ports/outbox.repository';
import type { IdempotencyRepository } from '../../modules/orders/application/ports/idempotency.repository';
import type { OrderItemRepository } from '../../modules/orders/application/ports/order-item.repository';
import type { OrderRepository } from '../../modules/orders/application/ports/order.repository';
import type { PaymentRepository } from '../../modules/payments/application/ports/payment.repository';
import type { ProductRepository } from '../../modules/products/application/ports/product.repository';

/** Repositories bound to one database transaction. Everything here commits or rolls back together. */
export interface TransactionContext {
  readonly products: ProductRepository;
  readonly orders: OrderRepository;
  readonly items: OrderItemRepository;
  readonly payments: PaymentRepository;
  readonly inventory: InventoryRepository;
  readonly shipments: ShipmentRepository;
  readonly entitlements: EntitlementRepository;
  readonly subscriptions: SubscriptionRepository;
  readonly events: OrderEventRepository;
  readonly outbox: OutboxRepository;
  readonly inbox: InboxRepository;
  readonly idempotency: IdempotencyRepository;
}

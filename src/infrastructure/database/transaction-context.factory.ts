import { PrismaEntitlementRepository } from '../../modules/fulfillment/infrastructure/prisma-entitlement.repository';
import { PrismaShipmentRepository } from '../../modules/fulfillment/infrastructure/prisma-shipment.repository';
import { PrismaSubscriptionRepository } from '../../modules/fulfillment/infrastructure/prisma-subscription.repository';
import { PrismaOrderEventRepository } from '../../modules/events/infrastructure/prisma-order-event.repository';
import { PrismaInventoryRepository } from '../../modules/inventory/infrastructure/prisma-inventory.repository';
import { PrismaInboxRepository } from '../../modules/messaging/infrastructure/prisma-inbox.repository';
import { PrismaOutboxRepository } from '../../modules/messaging/infrastructure/prisma-outbox.repository';
import { PrismaIdempotencyRepository } from '../../modules/orders/infrastructure/prisma-idempotency.repository';
import { PrismaOrderItemRepository } from '../../modules/orders/infrastructure/prisma-order-item.repository';
import { PrismaOrderRepository } from '../../modules/orders/infrastructure/prisma-order.repository';
import { PrismaPaymentRepository } from '../../modules/payments/infrastructure/prisma-payment.repository';
import { PrismaProductRepository } from '../../modules/products/infrastructure/prisma-product.repository';
import type { TransactionContext } from '../../shared/application/transaction-context';
import type { PrismaTx } from './prisma.service';

export function createTransactionContext(db: PrismaTx): TransactionContext {
  return {
    products: new PrismaProductRepository(db),
    orders: new PrismaOrderRepository(db),
    items: new PrismaOrderItemRepository(db),
    payments: new PrismaPaymentRepository(db),
    inventory: new PrismaInventoryRepository(db),
    shipments: new PrismaShipmentRepository(db),
    entitlements: new PrismaEntitlementRepository(db),
    subscriptions: new PrismaSubscriptionRepository(db),
    events: new PrismaOrderEventRepository(db),
    outbox: new PrismaOutboxRepository(db),
    inbox: new PrismaInboxRepository(db),
    idempotency: new PrismaIdempotencyRepository(db),
  };
}

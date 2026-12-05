import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../shared/application/id-generator';
import { hashRequest } from '../../../shared/application/request-hash';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { ORDER_EVENT_TYPES } from '../../events/domain/order-event';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';
import { ProductCache } from '../../products/infrastructure/product-cache';
import { ProductNotFoundError } from '../../products/domain/product.errors';
import { placeOrder, type OrderHeader, type OrderItemSnapshot } from '../domain/order';
import {
  IdempotencyKeyReuseError,
  InvalidOrderError,
  OrderNotFoundError,
} from '../domain/order.errors';

const IDEMPOTENCY_KEY_PATTERN = /^[\w.:-]{1,128}$/;

export interface CreateOrderCommand {
  customerId: string;
  lines: readonly { productId: string; quantity: number }[];
  paymentReference?: string | null;
  idempotencyKey: string;
  correlationId: string;
}

export interface CreateOrderResult {
  order: OrderHeader;
  items: OrderItemSnapshot[];
  /** True when an earlier request with the same key already created this order. */
  replayed: boolean;
}

@Injectable()
export class CreateOrderUseCase {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    private readonly productCache: ProductCache,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: CreateOrderCommand): Promise<CreateOrderResult> {
    if (!IDEMPOTENCY_KEY_PATTERN.test(command.idempotencyKey)) {
      throw new InvalidOrderError(
        'INVALID_IDEMPOTENCY_KEY',
        'Idempotency-Key header is required (1-128 characters: letters, digits, _ . : -)',
      );
    }

    // Prices always come from the catalog, never from the request.
    const productIds = [...new Set(command.lines.map((line) => line.productId))];
    const products = await this.productCache.getMany(productIds);
    const missing = productIds.filter((id) => !products.has(id));
    if (missing.length > 0) throw new ProductNotFoundError(missing);

    const draft = placeOrder({
      customerId: command.customerId,
      paymentReference: command.paymentReference,
      lines: command.lines.map((line) => {
        const product = products.get(line.productId);
        if (!product) throw new ProductNotFoundError([line.productId]);
        return { product, quantity: line.quantity };
      }),
    });

    // Hash the normalized order so equivalent bodies (merged duplicates, any order) match.
    const requestHash = hashRequest({
      customerId: draft.customerId,
      paymentReference: draft.paymentReference,
      items: draft.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
    });

    return this.uow.run(async (tx) => {
      const begin = await tx.idempotency.begin({
        customerId: draft.customerId,
        key: command.idempotencyKey,
        requestHash,
      });

      if (begin.kind === 'EXISTING') {
        if (begin.requestHash !== requestHash) {
          throw new IdempotencyKeyReuseError(command.idempotencyKey);
        }
        if (!begin.orderId) throw new Error('Idempotency key exists without an order');
        const order = await tx.orders.findHeader(begin.orderId);
        if (!order) throw new OrderNotFoundError(begin.orderId);
        return { order, items: await tx.orders.findItems(begin.orderId), replayed: true };
      }

      const { order, items } = await tx.orders.insert(draft);
      await tx.idempotency.attachOrder(begin.keyId, order.id);
      await tx.events.append({
        orderId: order.id,
        type: ORDER_EVENT_TYPES.ORDER_CREATED,
        data: {
          itemCount: items.length,
          total: {
            amountMinor: order.total.amountMinor.toString(),
            currency: order.total.currency,
          },
        },
        correlationId: command.correlationId,
        actor: 'api',
      });
      await tx.outbox.enqueue({
        aggregateId: order.id,
        type: MESSAGE_TYPES.ORDER_CREATED,
        payload: { orderId: order.id },
        correlationId: command.correlationId,
      });
      return { order, items, replayed: false };
    });
  }
}

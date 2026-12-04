import { Money } from '../../../shared/domain/money';
import { ProductInactiveError } from '../../products/domain/product.errors';
import type { Product, ProductType } from '../../products/domain/product';
import { InvalidOrderError, MixedCurrencyOrderError } from './order.errors';
import type { OrderItemStatus } from './order-item-status';
import type { OrderStatus } from './order-status';

export const MAX_DISTINCT_LINES = 50;
export const MAX_QUANTITY_PER_LINE = 1000;
export const MAX_CUSTOMER_ID_LENGTH = 128;
export const MAX_PAYMENT_REFERENCE_LENGTH = 128;

/** Persisted order header. */
export interface OrderHeader {
  readonly id: string;
  readonly customerId: string;
  readonly status: OrderStatus;
  readonly total: Money;
  readonly paymentReference: string | null;
  readonly cancelRequested: boolean;
  readonly version: number;
  readonly failureReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly completedAt: Date | null;
}

/** Persisted order item, including price snapshots and lease state. */
export interface OrderItemSnapshot {
  readonly id: string;
  readonly orderId: string;
  readonly productId: string;
  readonly productName: string;
  readonly productType: ProductType;
  readonly quantity: number;
  readonly unitPrice: Money;
  readonly lineTotal: Money;
  readonly status: OrderItemStatus;
  readonly attempts: number;
  readonly fencingToken: bigint;
  readonly lockedBy: string | null;
  readonly leaseExpiresAt: Date | null;
  readonly nextAttemptAt: Date | null;
  readonly lastError: string | null;
  readonly completedAt: Date | null;
}

export interface NewOrderItem {
  readonly productId: string;
  readonly productName: string;
  readonly productType: ProductType;
  readonly quantity: number;
  readonly unitPrice: Money;
  readonly lineTotal: Money;
}

export interface NewOrder {
  readonly customerId: string;
  readonly total: Money;
  readonly paymentReference: string | null;
  readonly items: readonly NewOrderItem[];
}

export interface OrderLineInput {
  product: Product;
  quantity: number;
}

export interface PlaceOrderInput {
  customerId: string;
  lines: readonly OrderLineInput[];
  paymentReference?: string | null;
}

/**
 * Pure order construction. Prices come from the catalog products passed in,
 * never from the client. Duplicate products are merged; items are sorted by
 * product id so every code path touches rows in the same order.
 */
export function placeOrder(input: PlaceOrderInput): NewOrder {
  const customerId = input.customerId.trim();
  if (customerId.length === 0 || customerId.length > MAX_CUSTOMER_ID_LENGTH) {
    throw new InvalidOrderError('INVALID_CUSTOMER', 'customerId must be 1-128 characters');
  }
  if (input.lines.length === 0) {
    throw new InvalidOrderError('EMPTY_ORDER', 'An order must contain at least one item');
  }

  const paymentReference = input.paymentReference?.trim() || null;
  if (paymentReference !== null && paymentReference.length > MAX_PAYMENT_REFERENCE_LENGTH) {
    throw new InvalidOrderError('INVALID_PAYMENT_REFERENCE', 'paymentReference is too long');
  }

  const merged = new Map<string, OrderLineInput>();
  for (const line of input.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new InvalidOrderError('INVALID_QUANTITY', 'Quantity must be a positive integer', {
        productId: line.product.id,
      });
    }
    const quantity = (merged.get(line.product.id)?.quantity ?? 0) + line.quantity;
    if (quantity > MAX_QUANTITY_PER_LINE) {
      throw new InvalidOrderError(
        'QUANTITY_TOO_LARGE',
        `Quantity per product is limited to ${MAX_QUANTITY_PER_LINE}`,
        { productId: line.product.id },
      );
    }
    merged.set(line.product.id, { product: line.product, quantity });
  }
  if (merged.size > MAX_DISTINCT_LINES) {
    throw new InvalidOrderError(
      'TOO_MANY_ITEMS',
      `An order may contain at most ${MAX_DISTINCT_LINES} distinct products`,
    );
  }

  const sorted = [...merged.values()].sort((a, b) => (a.product.id < b.product.id ? -1 : 1));
  const first = sorted[0];
  if (!first) {
    throw new InvalidOrderError('EMPTY_ORDER', 'An order must contain at least one item');
  }

  const currency = first.product.price.currency;
  let total = Money.zero(currency);
  const items: NewOrderItem[] = [];
  for (const { product, quantity } of sorted) {
    if (!product.active) throw new ProductInactiveError(product.id);
    if (product.price.currency !== currency) {
      throw new MixedCurrencyOrderError(currency, product.price.currency, product.id);
    }
    const lineTotal = product.price.multiply(quantity);
    total = total.add(lineTotal);
    items.push({
      productId: product.id,
      productName: product.name,
      productType: product.type,
      quantity,
      unitPrice: product.price,
      lineTotal,
    });
  }

  return { customerId, total, paymentReference, items };
}

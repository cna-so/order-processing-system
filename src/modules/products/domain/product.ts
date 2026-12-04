import { Money } from '../../../shared/domain/money';
import { InvalidProductError } from './product.errors';

export const PRODUCT_TYPES = ['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL'] as const;
export type ProductType = (typeof PRODUCT_TYPES)[number];

export interface Product {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly type: ProductType;
  readonly price: Money;
  readonly subscriptionDays: number | null;
  readonly digitalMetadata: Readonly<Record<string, unknown>> | null;
  readonly active: boolean;
  readonly createdAt: Date;
}

export interface NewProduct {
  readonly sku: string;
  readonly name: string;
  readonly type: ProductType;
  readonly price: Money;
  readonly subscriptionDays: number | null;
  readonly digitalMetadata: Readonly<Record<string, unknown>> | null;
  /** Only meaningful for PHYSICAL products. */
  readonly initialStock: number | null;
}

export interface NewProductInput {
  sku: string;
  name: string;
  type: ProductType;
  priceMinor: bigint;
  currency: string;
  subscriptionDays?: number | null;
  digitalMetadata?: Record<string, unknown> | null;
  initialStock?: number | null;
}

export const MAX_SUBSCRIPTION_DAYS = 3650;

export function newProduct(input: NewProductInput): NewProduct {
  const sku = input.sku.trim();
  const name = input.name.trim();
  if (sku.length === 0 || sku.length > 64) {
    throw new InvalidProductError('SKU must be 1-64 characters');
  }
  if (name.length === 0 || name.length > 200) {
    throw new InvalidProductError('Name must be 1-200 characters');
  }
  if (!PRODUCT_TYPES.includes(input.type)) {
    throw new InvalidProductError(`Unknown product type: ${String(input.type)}`);
  }

  const price = Money.of(input.priceMinor, input.currency);
  const days = input.subscriptionDays ?? null;
  const stock = input.initialStock ?? null;

  if (input.type === 'SUBSCRIPTION') {
    if (days === null || !Number.isInteger(days) || days < 1 || days > MAX_SUBSCRIPTION_DAYS) {
      throw new InvalidProductError(
        `Subscription products require subscriptionDays between 1 and ${MAX_SUBSCRIPTION_DAYS}`,
      );
    }
  } else if (days !== null) {
    throw new InvalidProductError('subscriptionDays is only valid for SUBSCRIPTION products');
  }

  if (input.type === 'PHYSICAL') {
    if (stock !== null && (!Number.isInteger(stock) || stock < 0)) {
      throw new InvalidProductError('initialStock must be a non-negative integer');
    }
  } else if (stock !== null) {
    throw new InvalidProductError('initialStock is only valid for PHYSICAL products');
  }

  return {
    sku,
    name,
    type: input.type,
    price,
    subscriptionDays: days,
    digitalMetadata: input.digitalMetadata ?? null,
    initialStock: input.type === 'PHYSICAL' ? (stock ?? 0) : null,
  };
}

import { Money } from '../../../src/shared/domain/money';
import type { Product } from '../../../src/modules/products/domain/product';

export function makeProduct(overrides: Partial<Product> & { id: string }): Product {
  return {
    sku: `SKU-${overrides.id}`,
    name: `Product ${overrides.id}`,
    type: 'DIGITAL',
    price: Money.of(1000n, 'USD'),
    subscriptionDays: null,
    digitalMetadata: null,
    active: true,
    createdAt: new Date(0),
    ...overrides,
  };
}

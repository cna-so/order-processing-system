import { newProduct } from '../../../src/modules/products/domain/product';
import { InvalidProductError } from '../../../src/modules/products/domain/product.errors';

const base = { sku: 'S1', name: 'Thing', priceMinor: 100n, currency: 'USD' } as const;

describe('newProduct', () => {
  it('requires subscription days for SUBSCRIPTION products only', () => {
    expect(() => newProduct({ ...base, type: 'SUBSCRIPTION' })).toThrow(InvalidProductError);
    expect(
      newProduct({ ...base, type: 'SUBSCRIPTION', subscriptionDays: 30 }).subscriptionDays,
    ).toBe(30);
    expect(() => newProduct({ ...base, type: 'DIGITAL', subscriptionDays: 30 })).toThrow(
      InvalidProductError,
    );
  });

  it('defaults physical stock to zero and rejects stock on other types', () => {
    expect(newProduct({ ...base, type: 'PHYSICAL' }).initialStock).toBe(0);
    expect(newProduct({ ...base, type: 'PHYSICAL', initialStock: 5 }).initialStock).toBe(5);
    expect(() => newProduct({ ...base, type: 'PHYSICAL', initialStock: -1 })).toThrow(
      InvalidProductError,
    );
    expect(() => newProduct({ ...base, type: 'DIGITAL', initialStock: 1 })).toThrow(
      InvalidProductError,
    );
  });

  it('rejects blank names and SKUs', () => {
    expect(() => newProduct({ ...base, type: 'DIGITAL', sku: ' ' })).toThrow(InvalidProductError);
    expect(() => newProduct({ ...base, type: 'DIGITAL', name: '' })).toThrow(InvalidProductError);
  });
});

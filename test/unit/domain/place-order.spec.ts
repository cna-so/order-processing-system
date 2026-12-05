import { Money } from '../../../src/shared/domain/money';
import { placeOrder } from '../../../src/modules/orders/domain/order';
import {
  InvalidOrderError,
  MixedCurrencyOrderError,
} from '../../../src/modules/orders/domain/order.errors';
import { ProductInactiveError } from '../../../src/modules/products/domain/product.errors';
import { makeProduct } from './fixtures';

const A = makeProduct({
  id: '00000000-0000-4000-8000-00000000000a',
  price: Money.of(1999n, 'USD'),
});
const B = makeProduct({
  id: '00000000-0000-4000-8000-00000000000b',
  type: 'PHYSICAL',
  price: Money.of(899n, 'USD'),
});

describe('placeOrder', () => {
  it('computes line totals and the order total on the server side', () => {
    const order = placeOrder({
      customerId: 'cust-1',
      lines: [
        { product: A, quantity: 2 },
        { product: B, quantity: 3 },
      ],
    });
    expect(order.items.map((i) => i.lineTotal.amountMinor)).toEqual([3998n, 2697n]);
    expect(order.total.amountMinor).toBe(6695n);
    expect(order.total.currency).toBe('USD');
  });

  it('snapshots name, type and unit price from the catalog', () => {
    const order = placeOrder({ customerId: 'c', lines: [{ product: B, quantity: 1 }] });
    expect(order.items[0]).toMatchObject({
      productId: B.id,
      productName: B.name,
      productType: 'PHYSICAL',
    });
    expect(order.items[0]?.unitPrice.amountMinor).toBe(899n);
  });

  it('merges duplicate products and sorts items by product id', () => {
    const order = placeOrder({
      customerId: 'c',
      lines: [
        { product: B, quantity: 1 },
        { product: A, quantity: 1 },
        { product: B, quantity: 2 },
      ],
    });
    expect(order.items.map((i) => [i.productId, i.quantity])).toEqual([
      [A.id, 1],
      [B.id, 3],
    ]);
  });

  it('rejects empty orders, bad quantities and oversized lines', () => {
    expect(() => placeOrder({ customerId: 'c', lines: [] })).toThrow(InvalidOrderError);
    for (const quantity of [0, -1, 1.5, Number.NaN]) {
      expect(() => placeOrder({ customerId: 'c', lines: [{ product: A, quantity }] })).toThrow(
        InvalidOrderError,
      );
    }
    expect(() => placeOrder({ customerId: 'c', lines: [{ product: A, quantity: 1001 }] })).toThrow(
      InvalidOrderError,
    );
  });

  it('rejects a blank customer id and too many distinct products', () => {
    expect(() => placeOrder({ customerId: '  ', lines: [{ product: A, quantity: 1 }] })).toThrow(
      InvalidOrderError,
    );
    const many = Array.from({ length: 51 }, (_, i) => ({
      product: makeProduct({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }),
      quantity: 1,
    }));
    expect(() => placeOrder({ customerId: 'c', lines: many })).toThrow(InvalidOrderError);
  });

  it('rejects inactive products and mixed currencies', () => {
    const inactive = makeProduct({ id: '00000000-0000-4000-8000-0000000000ff', active: false });
    expect(() =>
      placeOrder({ customerId: 'c', lines: [{ product: inactive, quantity: 1 }] }),
    ).toThrow(ProductInactiveError);
    const euro = makeProduct({
      id: '00000000-0000-4000-8000-0000000000ee',
      price: Money.of(100n, 'EUR'),
    });
    expect(() =>
      placeOrder({
        customerId: 'c',
        lines: [
          { product: A, quantity: 1 },
          { product: euro, quantity: 1 },
        ],
      }),
    ).toThrow(MixedCurrencyOrderError);
  });

  it('keeps the payment reference trimmed, or null when blank', () => {
    const lines = [{ product: A, quantity: 1 }];
    expect(
      placeOrder({ customerId: 'c', lines, paymentReference: ' ref-1 ' }).paymentReference,
    ).toBe('ref-1');
    expect(
      placeOrder({ customerId: 'c', lines, paymentReference: '  ' }).paymentReference,
    ).toBeNull();
  });
});

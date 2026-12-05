import { Money } from '../../../src/shared/domain/money';
import {
  presentEvent,
  presentItem,
} from '../../../src/modules/orders/presentation/order.presenter';
import { presentProduct } from '../../../src/modules/products/presentation/product.presenter';
import { makeProduct } from '../domain/fixtures';

describe('presenters', () => {
  it('serialize bigint-bearing domain objects to JSON without throwing', () => {
    const item = {
      id: 'i1',
      orderId: 'o1',
      productId: 'p1',
      productName: 'x',
      productType: 'PHYSICAL' as const,
      quantity: 2,
      unitPrice: Money.of(500n, 'USD'),
      lineTotal: Money.of(1000n, 'USD'),
      status: 'PROCESSING' as const,
      attempts: 1,
      fencingToken: 7n,
      lockedBy: 'worker',
      leaseExpiresAt: new Date(),
      nextAttemptAt: null,
      lastError: null,
      completedAt: null,
    };
    const json = JSON.parse(JSON.stringify(presentItem(item)));
    expect(json.lineTotal).toEqual({ amountMinor: '1000', currency: 'USD' });
    expect(json).not.toHaveProperty('fencingToken');
    expect(json).not.toHaveProperty('lockedBy');
  });

  it('renders event ids as strings', () => {
    const event = {
      id: 42n,
      orderId: 'o1',
      orderItemId: null,
      type: 'ORDER_CREATED',
      data: null,
      correlationId: 'c',
      actor: 'api',
      createdAt: new Date(),
    };
    expect(presentEvent(event).id).toBe('42');
    expect(() => JSON.stringify(presentEvent(event))).not.toThrow();
  });

  it('renders product prices as string minor units', () => {
    const json = JSON.parse(
      JSON.stringify(presentProduct(makeProduct({ id: 'p', price: Money.of(1999n, 'USD') }))),
    );
    expect(json.price).toEqual({ amountMinor: '1999', currency: 'USD' });
  });

  it('renders stock as null unless stock is supplied', () => {
    const product = makeProduct({ id: 'p' });
    expect(presentProduct(product).stock).toBeNull();
    const json = JSON.parse(
      JSON.stringify(presentProduct(product, { onHand: 5, reserved: 2, available: 3 })),
    );
    expect(json.stock).toEqual({ onHand: 5, reserved: 2, available: 3 });
  });
});

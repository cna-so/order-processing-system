import { DigitalItemProcessor } from '../../../src/modules/fulfillment/application/processors/digital-item.processor';
import {
  PhysicalItemProcessor,
  trackingNumberFor,
} from '../../../src/modules/fulfillment/application/processors/physical-item.processor';
import { SubscriptionItemProcessor } from '../../../src/modules/fulfillment/application/processors/subscription-item.processor';
import {
  InsufficientStockError,
  InvalidItemConfigurationError,
} from '../../../src/modules/fulfillment/domain/item-processing.errors';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const item = {
  id: '11111111-2222-3333-4444-555555555555',
  orderId: 'o1',
  productId: 'p1',
  quantity: 3,
} as never;
const context = { item, customerId: 'c1', now: NOW };

describe('DigitalItemProcessor', () => {
  it('grants access once and stays silent on replay', async () => {
    const grant = jest
      .fn()
      .mockResolvedValueOnce({ entitlementId: 'e1', created: true })
      .mockResolvedValue({ entitlementId: 'e1', created: false });
    const processor = new DigitalItemProcessor({ uuid: () => 'key-1' });
    const tx = { entitlements: { grant } } as never;

    expect(await processor.process(tx, context)).toEqual([
      { type: 'ENTITLEMENT_GRANTED', data: { entitlementId: 'e1' } },
    ]);
    expect(grant).toHaveBeenCalledWith({
      orderItemId: (item as { id: string }).id,
      customerId: 'c1',
      productId: 'p1',
      accessKey: 'key-1',
    });
    expect(await processor.process(tx, context)).toEqual([]);
  });
});

describe('SubscriptionItemProcessor', () => {
  const periodStart = NOW;
  const periodEnd = new Date('2026-04-01T00:00:00.000Z');

  it('extends by days times quantity', async () => {
    const applyExtension = jest
      .fn()
      .mockResolvedValue({ subscriptionId: 's1', periodStart, periodEnd, created: true });
    const tx = {
      products: { findById: jest.fn().mockResolvedValue({ subscriptionDays: 30 }) },
      subscriptions: { applyExtension },
    } as never;

    const events = await new SubscriptionItemProcessor().process(tx, context);
    expect(applyExtension).toHaveBeenCalledWith(
      expect.objectContaining({ days: 90, customerId: 'c1', productId: 'p1', now: NOW }),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'SUBSCRIPTION_ACTIVATED',
      data: { subscriptionId: 's1', days: 90 },
    });
  });

  it('reports nothing when this item already extended the subscription', async () => {
    const applyExtension = jest
      .fn()
      .mockResolvedValue({ subscriptionId: 's1', periodStart, periodEnd, created: false });
    const tx = {
      products: { findById: jest.fn().mockResolvedValue({ subscriptionDays: 30 }) },
      subscriptions: { applyExtension },
    } as never;
    expect(await new SubscriptionItemProcessor().process(tx, context)).toEqual([]);
  });

  it('fails permanently when the product has no duration', async () => {
    const tx = {
      products: { findById: jest.fn().mockResolvedValue({ subscriptionDays: null }) },
      subscriptions: { applyExtension: jest.fn() },
    } as never;
    await expect(new SubscriptionItemProcessor().process(tx, context)).rejects.toThrow(
      InvalidItemConfigurationError,
    );
  });
});

describe('PhysicalItemProcessor', () => {
  const tracking = trackingNumberFor((item as { id: string }).id);

  it('derives a deterministic tracking number from the item id', () => {
    expect(tracking).toBe('TRK-1111111122223333');
    expect(trackingNumberFor((item as { id: string }).id)).toBe(tracking);
  });

  it('reserves stock and creates the shipment', async () => {
    const reserve = jest.fn().mockResolvedValue('RESERVED');
    const create = jest.fn().mockResolvedValue({ shipmentId: 'sh1', created: true });
    const events = await new PhysicalItemProcessor().process(
      { inventory: { reserve }, shipments: { create } } as never,
      context,
    );

    expect(reserve).toHaveBeenCalledWith({
      orderItemId: (item as { id: string }).id,
      productId: 'p1',
      quantity: 3,
    });
    expect(create).toHaveBeenCalledWith({
      orderItemId: (item as { id: string }).id,
      orderId: 'o1',
      trackingNumber: tracking,
    });
    expect(events.map((e) => e.type)).toEqual(['INVENTORY_RESERVED', 'SHIPMENT_CREATED']);
  });

  it('is silent on replay', async () => {
    const reserve = jest.fn().mockResolvedValue('ALREADY_RESERVED');
    const create = jest.fn().mockResolvedValue({ shipmentId: 'sh1', created: false });
    expect(
      await new PhysicalItemProcessor().process(
        { inventory: { reserve }, shipments: { create } } as never,
        context,
      ),
    ).toEqual([]);
  });

  it('fails permanently without creating a shipment when stock is insufficient', async () => {
    const create = jest.fn();
    const tx = {
      inventory: { reserve: jest.fn().mockResolvedValue('INSUFFICIENT_STOCK') },
      shipments: { create },
    } as never;
    await expect(new PhysicalItemProcessor().process(tx, context)).rejects.toThrow(
      InsufficientStockError,
    );
    expect(create).not.toHaveBeenCalled();
  });
});

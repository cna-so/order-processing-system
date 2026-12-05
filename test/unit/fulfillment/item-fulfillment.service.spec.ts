import {
  ItemFulfillmentService,
  itemRetryDelayMs,
} from '../../../src/modules/fulfillment/application/item-fulfillment.service';
import {
  InsufficientStockError,
  ItemNotReadyError,
} from '../../../src/modules/fulfillment/domain/item-processing.errors';
import { NonRetryableError } from '../../../src/shared/errors/non-retryable.error';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const config = { WORKER_ID: 'w1', LEASE_SECONDS: 60, MAX_DELIVERY_ATTEMPTS: 5 };
const input = { orderId: 'o1', itemId: 'i1', correlationId: 'corr' };

const claimed = (attempts = 1) => ({
  kind: 'CLAIMED' as const,
  customerId: 'c1',
  item: {
    id: 'i1',
    orderId: 'o1',
    productId: 'p1',
    productType: 'PHYSICAL',
    quantity: 1,
    attempts,
    fencingToken: 7n,
  },
});

function setup(
  options: { claim?: unknown; itemsAfter?: { status: string; lastError?: string | null }[] } = {},
) {
  const tx = {
    items: {
      claim: jest.fn().mockResolvedValue(options.claim ?? claimed()),
      complete: jest.fn().mockResolvedValue(true),
      fail: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(true),
    },
    orders: {
      lockHeader: jest
        .fn()
        .mockResolvedValue({ id: 'o1', status: 'FULFILLING', cancelRequested: false }),
      findItems: jest
        .fn()
        .mockResolvedValue(
          (options.itemsAfter ?? [{ status: 'COMPLETED' }]).map((i) => ({
            id: 'i1',
            lastError: null,
            ...i,
          })),
        ),
      transition: jest.fn().mockResolvedValue(true),
    },
    events: { append: jest.fn() },
    outbox: { enqueue: jest.fn() },
  };
  const uow = { run: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)) };
  const release = jest.fn().mockResolvedValue(true);
  const lock = {
    tryAcquire: jest.fn().mockResolvedValue({ status: 'ACQUIRED', handle: { release } }),
  };
  const processor = {
    type: 'PHYSICAL' as const,
    process: jest.fn().mockResolvedValue([{ type: 'SHIPMENT_CREATED', data: {} }]),
  };
  const service = new ItemFulfillmentService(
    uow as never,
    lock as never,
    { now: () => NOW },
    [processor] as never,
    config,
  );
  return { tx, uow, lock, release, processor, service };
}

const eventTypes = (tx: ReturnType<typeof setup>['tx']) =>
  tx.events.append.mock.calls.map((c) => c[0].type);
const lease = { itemId: 'i1', workerId: 'w1', fencingToken: 7n };

describe('ItemFulfillmentService', () => {
  it('claims, runs the processor, completes with the fencing token and aggregates the order', async () => {
    const { tx, release, service } = setup();
    expect(await service.process(input)).toEqual({ result: 'COMPLETED', productType: 'PHYSICAL' });

    expect(tx.items.claim).toHaveBeenCalledWith({ itemId: 'i1', workerId: 'w1', leaseSeconds: 60 });
    expect(tx.items.complete).toHaveBeenCalledWith(lease);
    expect(eventTypes(tx)).toEqual([
      'ITEM_PROCESSING_STARTED',
      'SHIPMENT_CREATED',
      'ITEM_COMPLETED',
      'ORDER_COMPLETED',
    ]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('treats a lost lease as a rollback, not as an item failure', async () => {
    const { tx, service } = setup();
    tx.items.complete.mockResolvedValue(false);
    expect(await service.process(input)).toEqual({ result: 'LEASE_LOST', productType: 'PHYSICAL' });
    expect(tx.items.fail).not.toHaveBeenCalled();
    expect(tx.items.release).not.toHaveBeenCalled();
    expect(eventTypes(tx)).not.toContain('ITEM_COMPLETED');
  });

  it('fails the item permanently and refreshes the order when stock runs out', async () => {
    const { tx, processor, service } = setup({
      itemsAfter: [{ status: 'FAILED', lastError: 'no stock' }],
    });
    processor.process.mockRejectedValue(new InsufficientStockError('p1', 1));

    expect(await service.process(input)).toEqual({ result: 'FAILED', productType: 'PHYSICAL' });
    expect(tx.items.fail).toHaveBeenCalledWith({
      ...lease,
      error: expect.stringContaining('Not enough stock'),
    });
    expect(eventTypes(tx)).toEqual(['ITEM_PROCESSING_STARTED', 'ITEM_FAILED', 'ORDER_FAILED']);
    expect(tx.orders.transition).toHaveBeenCalledWith(expect.objectContaining({ to: 'FAILED' }));
  });

  it('releases the item with a delayed retry message after a transient error', async () => {
    const { tx, processor, service } = setup();
    processor.process.mockRejectedValue(new Error('deadlock detected'));

    expect(await service.process(input)).toEqual({
      result: 'RETRY_SCHEDULED',
      productType: 'PHYSICAL',
    });
    const retryAt = new Date(NOW.getTime() + 5000);
    expect(tx.items.release).toHaveBeenCalledWith({
      ...lease,
      error: 'deadlock detected',
      retryAt,
    });
    expect(tx.outbox.enqueue).toHaveBeenCalledWith({
      aggregateId: 'o1',
      type: 'item.process_requested',
      payload: { orderId: 'o1', itemId: 'i1' },
      correlationId: 'corr',
      availableAt: retryAt,
    });
    expect(eventTypes(tx)).toContain('RETRY_SCHEDULED');
  });

  it('gives up after the maximum number of attempts', async () => {
    const { tx, processor, service } = setup({ claim: claimed(5) });
    processor.process.mockRejectedValue(new Error('still broken'));
    expect((await service.process(input)).result).toBe('FAILED');
    expect(tx.items.release).not.toHaveBeenCalled();
  });

  it('skips items that are already finished', async () => {
    const { processor, service } = setup({
      claim: { kind: 'NOT_CLAIMABLE', reason: 'ALREADY_COMPLETED' },
    });
    expect(await service.process(input)).toEqual({ result: 'SKIPPED', productType: null });
    expect(processor.process).not.toHaveBeenCalled();
  });

  it('asks for a retry when another worker holds the lease', async () => {
    const { service } = setup({ claim: { kind: 'NOT_CLAIMABLE', reason: 'LOCKED_BY_OTHER' } });
    await expect(service.process(input)).rejects.toThrow(ItemNotReadyError);
  });

  it('dead-letters an unknown item', async () => {
    const { service } = setup({ claim: { kind: 'NOT_CLAIMABLE', reason: 'NOT_FOUND' } });
    await expect(service.process(input)).rejects.toThrow(NonRetryableError);
  });

  it('does not touch PostgreSQL when the Redis lock is busy', async () => {
    const { uow, lock, service } = setup();
    lock.tryAcquire.mockResolvedValue({ status: 'BUSY' });
    await expect(service.process(input)).rejects.toThrow(ItemNotReadyError);
    expect(uow.run).not.toHaveBeenCalled();
  });

  it('proceeds when Redis is unavailable', async () => {
    const { lock, service } = setup();
    lock.tryAcquire.mockResolvedValue({ status: 'UNAVAILABLE' });
    expect((await service.process(input)).result).toBe('COMPLETED');
  });

  it('backs off exponentially up to five minutes', () => {
    expect([1, 2, 3, 6, 10].map(itemRetryDelayMs)).toEqual([
      5000, 10_000, 20_000, 160_000, 300_000,
    ]);
  });
});

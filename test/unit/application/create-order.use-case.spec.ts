import { Money } from '../../../src/shared/domain/money';
import { CreateOrderUseCase } from '../../../src/modules/orders/application/create-order.use-case';
import {
  IdempotencyKeyReuseError,
  InvalidOrderError,
} from '../../../src/modules/orders/domain/order.errors';
import { ProductNotFoundError } from '../../../src/modules/products/domain/product.errors';
import { makeProduct } from '../domain/fixtures';

const A = makeProduct({
  id: '00000000-0000-4000-8000-00000000000a',
  price: Money.of(1000n, 'USD'),
});
const B = makeProduct({ id: '00000000-0000-4000-8000-00000000000b', price: Money.of(500n, 'USD') });

function setup(begin: unknown, products = [A, B]) {
  const tx = {
    idempotency: { begin: jest.fn().mockResolvedValue(begin), attachOrder: jest.fn() },
    orders: {
      insert: jest.fn().mockResolvedValue({
        order: { id: 'o1', total: Money.of(2500n, 'USD') },
        items: [{ id: 'i1' }, { id: 'i2' }],
      }),
      findHeader: jest.fn().mockResolvedValue({ id: 'o1' }),
      findItems: jest.fn().mockResolvedValue([{ id: 'i1' }]),
    },
    events: { append: jest.fn() },
    outbox: { enqueue: jest.fn() },
  };
  const uow = { run: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)) };
  const cache = { getMany: jest.fn(async () => new Map(products.map((p) => [p.id, p]))) };
  const useCase = new CreateOrderUseCase(uow as never, cache as never, { uuid: () => 'generated' });
  return { tx, uow, useCase };
}

const command = {
  customerId: 'c1',
  lines: [
    { productId: A.id, quantity: 2 },
    { productId: B.id, quantity: 1 },
  ],
  idempotencyKey: 'key-1',
  correlationId: 'corr-1',
};

describe('CreateOrderUseCase', () => {
  it('stores the order, its event and the outbox message in one transaction', async () => {
    const { tx, uow, useCase } = setup({ kind: 'NEW', keyId: 'k1' });
    const result = await useCase.execute(command);

    expect(result.replayed).toBe(false);
    expect(uow.run).toHaveBeenCalledTimes(1);
    expect(tx.idempotency.begin).toHaveBeenCalledWith({
      customerId: 'c1',
      key: 'key-1',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(tx.idempotency.attachOrder).toHaveBeenCalledWith('k1', 'o1');
    expect(tx.events.append).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'o1', type: 'ORDER_CREATED', correlationId: 'corr-1' }),
    );
    expect(tx.outbox.enqueue).toHaveBeenCalledWith({
      aggregateId: 'o1',
      type: 'order.created',
      payload: { orderId: 'o1' },
      correlationId: 'corr-1',
    });
  });

  it('prices the order from the catalog and passes server-side totals to the repository', async () => {
    const { tx, useCase } = setup({ kind: 'NEW', keyId: 'k1' });
    await useCase.execute(command);
    const draft = tx.orders.insert.mock.calls[0]![0];
    expect(draft.total.amountMinor).toBe(2500n);
  });

  it('replays the original order for the same key and body without writing anything', async () => {
    const first = setup({ kind: 'NEW', keyId: 'k1' });
    await first.useCase.execute(command);
    const hash = first.tx.idempotency.begin.mock.calls[0]![0].requestHash;

    const { tx, useCase } = setup({ kind: 'EXISTING', requestHash: hash, orderId: 'o1' });
    const result = await useCase.execute(command);

    expect(result.replayed).toBe(true);
    expect(tx.orders.insert).not.toHaveBeenCalled();
    expect(tx.events.append).not.toHaveBeenCalled();
    expect(tx.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('rejects the same key with a different body', async () => {
    const { useCase } = setup({ kind: 'EXISTING', requestHash: 'f'.repeat(64), orderId: 'o1' });
    await expect(useCase.execute(command)).rejects.toThrow(IdempotencyKeyReuseError);
  });

  it('hashes equivalent bodies identically (merged duplicates, any order)', async () => {
    const one = setup({ kind: 'NEW', keyId: 'k1' });
    await one.useCase.execute({
      ...command,
      lines: [
        { productId: A.id, quantity: 1 },
        { productId: B.id, quantity: 1 },
        { productId: A.id, quantity: 1 },
      ],
    });
    const two = setup({ kind: 'NEW', keyId: 'k1' });
    await two.useCase.execute({
      ...command,
      lines: [
        { productId: B.id, quantity: 1 },
        { productId: A.id, quantity: 2 },
      ],
    });

    expect(one.tx.idempotency.begin.mock.calls[0]![0].requestHash).toBe(
      two.tx.idempotency.begin.mock.calls[0]![0].requestHash,
    );
  });

  it('rejects unknown products before opening a transaction', async () => {
    const { uow, useCase } = setup({ kind: 'NEW', keyId: 'k1' }, [A]);
    await expect(useCase.execute(command)).rejects.toThrow(ProductNotFoundError);
    expect(uow.run).not.toHaveBeenCalled();
  });

  it('rejects a missing or malformed idempotency key', async () => {
    const { uow, useCase } = setup({ kind: 'NEW', keyId: 'k1' });
    await expect(useCase.execute({ ...command, idempotencyKey: '' })).rejects.toThrow(
      InvalidOrderError,
    );
    await expect(useCase.execute({ ...command, idempotencyKey: 'bad key!' })).rejects.toThrow(
      InvalidOrderError,
    );
    expect(uow.run).not.toHaveBeenCalled();
  });
});

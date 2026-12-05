import { StartFulfillmentUseCase } from '../../../src/modules/fulfillment/application/start-fulfillment.use-case';
import { NonRetryableError } from '../../../src/shared/errors/non-retryable.error';

function setup(
  order: Record<string, unknown> | null,
  itemStatuses: string[] = ['PENDING', 'PENDING'],
) {
  const tx = {
    inbox: { tryRecord: jest.fn().mockResolvedValue(true) },
    orders: {
      lockHeader: jest
        .fn()
        .mockResolvedValue(order && { id: 'o1', status: 'PAID', cancelRequested: false, ...order }),
      transition: jest.fn().mockResolvedValue(true),
      findItems: jest
        .fn()
        .mockResolvedValue(itemStatuses.map((status, n) => ({ id: `i${n}`, status }))),
    },
    outbox: { enqueue: jest.fn() },
  };
  const uow = { run: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)) };
  return { tx, useCase: new StartFulfillmentUseCase(uow as never) };
}

const input = { orderId: 'o1', messageId: 'm1', correlationId: 'corr' };

describe('StartFulfillmentUseCase', () => {
  it('moves PAID to FULFILLING and announces each pending item', async () => {
    const { tx, useCase } = setup({}, ['PENDING', 'COMPLETED', 'PENDING']);
    expect(await useCase.execute(input)).toBe('STARTED');
    expect(tx.orders.transition).toHaveBeenCalledWith({
      orderId: 'o1',
      to: 'FULFILLING',
      from: ['PAID'],
    });
    expect(tx.outbox.enqueue.mock.calls.map((c) => c[0].payload)).toEqual([
      { orderId: 'o1', itemId: 'i0' },
      { orderId: 'o1', itemId: 'i2' },
    ]);
  });

  it('asks for compensation instead of starting when cancellation was requested', async () => {
    const { tx, useCase } = setup({ cancelRequested: true });
    expect(await useCase.execute(input)).toBe('COMPENSATION_REQUESTED');
    expect(tx.orders.transition).not.toHaveBeenCalled();
    expect(tx.outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'order.compensation_requested' }),
    );
  });

  it('skips orders that are not PAID', async () => {
    const { tx, useCase } = setup({ status: 'FULFILLING' });
    expect(await useCase.execute(input)).toBe('SKIPPED');
    expect(tx.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('ignores a duplicate message', async () => {
    const { tx, useCase } = setup({});
    tx.inbox.tryRecord.mockResolvedValue(false);
    expect(await useCase.execute(input)).toBe('DUPLICATE');
    expect(tx.orders.lockHeader).not.toHaveBeenCalled();
  });

  it('dead-letters a message for an unknown order', async () => {
    await expect(setup(null).useCase.execute(input)).rejects.toThrow(NonRetryableError);
  });
});

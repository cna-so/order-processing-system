import { refreshOrderStatus } from '../../../src/modules/orders/application/refresh-order-status';

function setup(
  order: Record<string, unknown>,
  items: { status: string; lastError?: string | null }[],
) {
  const tx = {
    orders: {
      lockHeader: jest
        .fn()
        .mockResolvedValue({ id: 'o1', status: 'FULFILLING', cancelRequested: false, ...order }),
      findItems: jest
        .fn()
        .mockResolvedValue(items.map((i, n) => ({ id: `i${n}`, lastError: null, ...i }))),
      transition: jest.fn().mockResolvedValue(true),
    },
    events: { append: jest.fn() },
    outbox: { enqueue: jest.fn() },
  };
  return tx;
}

describe('refreshOrderStatus', () => {
  it('completes the order when every item is completed', async () => {
    const tx = setup({}, [{ status: 'COMPLETED' }, { status: 'COMPLETED' }]);
    expect(await refreshOrderStatus(tx as never, 'o1', 'corr')).toBe('COMPLETED');
    expect(tx.orders.transition).toHaveBeenCalledWith({
      orderId: 'o1',
      to: 'COMPLETED',
      from: ['FULFILLING'],
    });
    expect(tx.events.append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_COMPLETED',
        data: { itemStatuses: { COMPLETED: 2 } },
      }),
    );
  });

  it('keeps completed items and reports PARTIALLY_FULFILLED with the failure reason', async () => {
    const tx = setup({}, [
      { status: 'COMPLETED' },
      { status: 'FAILED', lastError: 'Not enough stock' },
    ]);
    expect(await refreshOrderStatus(tx as never, 'o1', 'corr')).toBe('PARTIALLY_FULFILLED');
    expect(tx.orders.transition).toHaveBeenCalledWith({
      orderId: 'o1',
      to: 'PARTIALLY_FULFILLED',
      from: ['FULFILLING'],
      failureReason: 'Not enough stock',
    });
  });

  it('fails the order when nothing completed', async () => {
    const tx = setup({}, [{ status: 'FAILED', lastError: 'boom' }]);
    expect(await refreshOrderStatus(tx as never, 'o1', 'corr')).toBe('FAILED');
  });

  it('writes nothing while items are still running', async () => {
    const tx = setup({}, [{ status: 'COMPLETED' }, { status: 'PROCESSING' }]);
    expect(await refreshOrderStatus(tx as never, 'o1', 'corr')).toBe('FULFILLING');
    expect(tx.orders.transition).not.toHaveBeenCalled();
    expect(tx.events.append).not.toHaveBeenCalled();
    expect(tx.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('requests compensation once a cancelled order has settled with completed items', async () => {
    const tx = setup({ cancelRequested: true }, [{ status: 'COMPLETED' }, { status: 'CANCELLED' }]);
    expect(await refreshOrderStatus(tx as never, 'o1', 'corr')).toBe('FULFILLING');
    expect(tx.outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'order.compensation_requested' }),
    );
  });

  it('does not request compensation while an item is still running', async () => {
    const tx = setup({ cancelRequested: true }, [
      { status: 'COMPLETED' },
      { status: 'PROCESSING' },
    ]);
    await refreshOrderStatus(tx as never, 'o1', 'corr');
    expect(tx.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('cancels the order when every item was cancelled', async () => {
    const tx = setup({ cancelRequested: true }, [{ status: 'CANCELLED' }, { status: 'CANCELLED' }]);
    expect(await refreshOrderStatus(tx as never, 'o1', 'corr')).toBe('CANCELLED');
  });
});

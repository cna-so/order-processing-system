import { PaymentReconciliationSweeper } from '../../../src/modules/payments/infrastructure/payment-reconciliation-sweeper';

function setup(
  lockStatus: 'ACQUIRED' | 'BUSY' | 'UNAVAILABLE',
  stale: { id: string; orderId: string }[],
) {
  const tx = {
    payments: { findUnknownOlderThan: jest.fn().mockResolvedValue(stale) },
    outbox: { enqueue: jest.fn() },
  };
  const uow = { run: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)) };
  const lock = {
    tryAcquire: jest
      .fn()
      .mockResolvedValue(
        lockStatus === 'ACQUIRED'
          ? { status: 'ACQUIRED', handle: { release: jest.fn() } }
          : { status: lockStatus },
      ),
  };
  const now = new Date('2026-01-01T01:00:00.000Z');
  const sweeper = new PaymentReconciliationSweeper(
    uow as never,
    { now: () => now },
    lock as never,
    { uuid: () => 'corr' },
  );
  return { tx, uow, lock, sweeper, now };
}

describe('PaymentReconciliationSweeper', () => {
  it('re-announces stale UNKNOWN payments', async () => {
    const { tx, sweeper, now } = setup('ACQUIRED', [
      { id: 'p1', orderId: 'o1' },
      { id: 'p2', orderId: 'o2' },
    ]);
    expect(await sweeper.runOnce()).toBe(2);
    expect(tx.payments.findUnknownOlderThan).toHaveBeenCalledWith({
      olderThan: new Date(now.getTime() - 5 * 60_000),
      limit: 50,
    });
    expect(tx.outbox.enqueue).toHaveBeenCalledWith({
      aggregateId: 'o1',
      type: 'payment.unknown',
      payload: { orderId: 'o1', paymentId: 'p1' },
      correlationId: 'corr',
    });
  });

  it('does nothing when another worker leads this window', async () => {
    const { uow, sweeper } = setup('BUSY', [{ id: 'p1', orderId: 'o1' }]);
    expect(await sweeper.runOnce()).toBe(0);
    expect(uow.run).not.toHaveBeenCalled();
  });

  it('still sweeps when Redis is unavailable', async () => {
    const { sweeper } = setup('UNAVAILABLE', [{ id: 'p1', orderId: 'o1' }]);
    expect(await sweeper.runOnce()).toBe(1);
  });
});

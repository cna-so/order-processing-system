import {
  OutboxRelay,
  outboxBackoffMs,
  toEnvelope,
} from '../../../src/modules/messaging/infrastructure/outbox-relay';

const record = (id: string, attempts = 1) => ({
  id,
  aggregateId: 'o1',
  type: 'order.created' as const,
  payload: { orderId: 'o1' },
  correlationId: 'corr-1',
  attempts,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
});

function setup(
  records: ReturnType<typeof record>[],
  publisherOverrides: Record<string, unknown> = {},
) {
  const tx = {
    outbox: {
      claimBatch: jest.fn().mockResolvedValue(records),
      markPublished: jest.fn(),
      markFailed: jest.fn(),
      countPending: jest.fn().mockResolvedValue(0),
    },
  };
  const uow = { run: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)) };
  const publisher = { publish: jest.fn().mockResolvedValue(undefined), ...publisherOverrides };
  const metrics = { outboxPublished: { inc: jest.fn() }, outboxPending: { set: jest.fn() } };
  const relay = new OutboxRelay(
    uow as never,
    publisher as never,
    { OUTBOX_POLL_MS: 500, OUTBOX_BATCH_SIZE: 10 },
    metrics as never,
  );
  return { tx, publisher, metrics, relay };
}

describe('OutboxRelay', () => {
  it('publishes each claimed row as an envelope keyed by the outbox id, then marks it published', async () => {
    const { tx, publisher, relay } = setup([record('m1'), record('m2')]);
    const result = await relay.runOnce();

    expect(result).toEqual({ published: 2, failed: 0, skipped: false });
    expect(publisher.publish).toHaveBeenNthCalledWith(1, {
      messageId: 'm1',
      type: 'order.created',
      aggregateId: 'o1',
      correlationId: 'corr-1',
      occurredAt: '2026-01-01T00:00:00.000Z',
      payload: { orderId: 'o1' },
    });
    expect(tx.outbox.markPublished).toHaveBeenCalledTimes(2);
  });

  it('backs off a failed row and keeps publishing the rest of the batch', async () => {
    const publish = jest.fn().mockRejectedValueOnce(new Error('nack')).mockResolvedValue(undefined);
    const { tx, relay } = setup([record('m1', 3), record('m2')], { publish });
    const result = await relay.runOnce();

    expect(result).toEqual({ published: 1, failed: 1, skipped: false });
    expect(tx.outbox.markFailed).toHaveBeenCalledWith({
      id: 'm1',
      error: 'nack',
      retryDelayMs: 4000,
    });
    expect(tx.outbox.markPublished).toHaveBeenCalledTimes(1);
  });

  it('does not claim anything while the broker is unavailable', async () => {
    const { tx, relay } = setup([record('m1')], { isAvailable: () => false });
    expect(await relay.runOnce()).toEqual({ published: 0, failed: 0, skipped: true });
    expect(tx.outbox.claimBatch).not.toHaveBeenCalled();
  });

  it('survives a failing markPublished: the message is already at the broker', async () => {
    const { tx, relay } = setup([record('m1')]);
    tx.outbox.markPublished.mockRejectedValue(new Error('db down'));
    expect(await relay.runOnce()).toEqual({ published: 1, failed: 0, skipped: false });
  });
});

describe('outbox helpers', () => {
  it('grows the backoff exponentially up to one minute', () => {
    expect([1, 2, 3, 4, 7, 20].map(outboxBackoffMs)).toEqual([
      1000, 2000, 4000, 8000, 60_000, 60_000,
    ]);
    expect(outboxBackoffMs(0)).toBe(1000);
  });

  it('builds envelopes with a stable message id', () => {
    expect(toEnvelope(record('abc')).messageId).toBe('abc');
  });
});

import { Money } from '../../../src/shared/domain/money';
import {
  PaymentProcessor,
  PaymentStillPendingError,
} from '../../../src/modules/payments/application/payment-processor';
import { NonRetryableError } from '../../../src/shared/errors/non-retryable.error';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const amount = Money.of(1500n, 'USD');

const order = (status: string, overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  status,
  total: amount,
  paymentReference: null,
  cancelRequested: false,
  ...overrides,
});

const payment = (status = 'PENDING') => ({
  id: 'p1',
  orderId: 'o1',
  status,
  amount,
  providerReference: 'pay_o1_1',
  attempts: 1,
});

function makeTx() {
  return {
    orders: { lockHeader: jest.fn(), transition: jest.fn().mockResolvedValue(true) },
    payments: {
      createPendingIfAbsent: jest.fn(),
      findByOrderId: jest.fn(),
      lockByOrderId: jest.fn(),
      transition: jest.fn().mockResolvedValue(true),
    },
    events: { append: jest.fn() },
    outbox: { enqueue: jest.fn() },
    inbox: { tryRecord: jest.fn().mockResolvedValue(true) },
  };
}

function setup(timeoutMs = 1000) {
  const tx = makeTx();
  const uow = { run: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)) };
  const gateway = { charge: jest.fn(), lookup: jest.fn(), refund: jest.fn() };
  const processor = new PaymentProcessor(
    uow as never,
    gateway as never,
    { now: () => NOW },
    { PAYMENT_TIMEOUT_MS: timeoutMs },
  );
  return { tx, uow, gateway, processor };
}

const input = { orderId: 'o1', messageId: 'm1', correlationId: 'corr-1' };
const eventTypes = (tx: ReturnType<typeof makeTx>) =>
  tx.events.append.mock.calls.map((c) => c[0].type);

/** Wires the claim step and the record step of process() for an order that starts PENDING. */
function arrangeFreshOrder(
  tx: ReturnType<typeof makeTx>,
  orderOverrides: Record<string, unknown> = {},
) {
  tx.orders.lockHeader
    .mockResolvedValueOnce(order('PENDING', orderOverrides))
    .mockResolvedValueOnce(order('PAYMENT_PROCESSING', orderOverrides));
  tx.payments.createPendingIfAbsent.mockResolvedValue(payment());
  tx.payments.lockByOrderId.mockResolvedValue(payment());
}

describe('PaymentProcessor.process', () => {
  it('charges once with the stable provider reference and records success', async () => {
    const { tx, gateway, processor } = setup();
    arrangeFreshOrder(tx, { paymentReference: 'ref-1' });
    gateway.charge.mockResolvedValue({ kind: 'SUCCEEDED', transactionId: 'txn_1' });

    expect(await processor.process(input)).toBe('PAID');
    expect(gateway.charge).toHaveBeenCalledTimes(1);
    expect(gateway.charge).toHaveBeenCalledWith({
      providerReference: 'pay_o1_1',
      orderId: 'o1',
      amount,
      customerReference: 'ref-1',
    });
    expect(eventTypes(tx)).toEqual(['PAYMENT_STARTED', 'PAYMENT_SUCCEEDED']);
    expect(tx.orders.transition).toHaveBeenLastCalledWith({
      orderId: 'o1',
      to: 'PAID',
      from: ['PAYMENT_PROCESSING'],
    });
    expect(tx.outbox.enqueue).toHaveBeenCalledWith({
      aggregateId: 'o1',
      type: 'payment.succeeded',
      payload: { orderId: 'o1' },
      correlationId: 'corr-1',
    });
  });

  it('records a decline as PAYMENT_FAILED without publishing a success message', async () => {
    const { tx, gateway, processor } = setup();
    arrangeFreshOrder(tx);
    gateway.charge.mockResolvedValue({ kind: 'DECLINED', reason: 'no funds' });

    expect(await processor.process(input)).toBe('FAILED');
    expect(tx.orders.transition).toHaveBeenLastCalledWith({
      orderId: 'o1',
      to: 'PAYMENT_FAILED',
      from: ['PAYMENT_PROCESSING'],
      failureReason: 'no funds',
    });
    expect(tx.outbox.enqueue).not.toHaveBeenCalled();
    expect(eventTypes(tx)).toEqual(['PAYMENT_STARTED', 'PAYMENT_FAILED']);
  });

  it('treats a provider error as UNKNOWN and schedules reconciliation, never a second charge', async () => {
    const { tx, gateway, processor } = setup();
    arrangeFreshOrder(tx);
    gateway.charge.mockRejectedValue(new Error('socket hang up'));

    expect(await processor.process(input)).toBe('UNKNOWN');
    expect(gateway.charge).toHaveBeenCalledTimes(1);
    expect(tx.payments.transition).toHaveBeenCalledWith({
      paymentId: 'p1',
      from: ['PENDING'],
      to: 'UNKNOWN',
    });
    expect(tx.outbox.enqueue).toHaveBeenCalledWith({
      aggregateId: 'o1',
      type: 'payment.unknown',
      payload: { orderId: 'o1', paymentId: 'p1' },
      correlationId: 'corr-1',
      availableAt: new Date(NOW.getTime() + 15_000),
    });
  });

  it('treats a provider timeout as UNKNOWN', async () => {
    const { tx, gateway, processor } = setup(20);
    arrangeFreshOrder(tx);
    gateway.charge.mockReturnValue(new Promise(() => undefined));
    expect(await processor.process(input)).toBe('UNKNOWN');
  });

  it('skips orders that are not waiting for payment and never calls the provider', async () => {
    const { tx, gateway, processor } = setup();
    tx.orders.lockHeader.mockResolvedValue(order('PAID'));
    expect(await processor.process(input)).toBe('SKIPPED');
    expect(gateway.charge).not.toHaveBeenCalled();
  });

  it('re-charges with the same reference when a crashed worker left the order PAYMENT_PROCESSING', async () => {
    const { tx, gateway, processor } = setup();
    tx.orders.lockHeader
      .mockResolvedValueOnce(order('PAYMENT_PROCESSING'))
      .mockResolvedValueOnce(order('PAYMENT_PROCESSING'));
    tx.payments.findByOrderId.mockResolvedValue(payment());
    tx.payments.lockByOrderId.mockResolvedValue(payment());
    gateway.charge.mockResolvedValue({ kind: 'SUCCEEDED', transactionId: 'txn_1' });

    expect(await processor.process(input)).toBe('PAID');
    expect(gateway.charge.mock.calls[0]![0].providerReference).toBe('pay_o1_1');
    expect(tx.payments.createPendingIfAbsent).not.toHaveBeenCalled();
    expect(eventTypes(tx)).toEqual(['PAYMENT_SUCCEEDED']);
  });

  it('detects a duplicate message through the inbox and changes nothing', async () => {
    const { tx, gateway, processor } = setup();
    arrangeFreshOrder(tx);
    gateway.charge.mockResolvedValue({ kind: 'SUCCEEDED', transactionId: 'txn_1' });
    tx.inbox.tryRecord.mockResolvedValue(false);

    expect(await processor.process(input)).toBe('DUPLICATE');
    expect(tx.payments.transition).not.toHaveBeenCalled();
    expect(tx.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('does nothing when another worker already resolved the payment', async () => {
    const { tx, gateway, processor } = setup();
    arrangeFreshOrder(tx);
    gateway.charge.mockResolvedValue({ kind: 'SUCCEEDED', transactionId: 'txn_1' });
    tx.payments.transition.mockResolvedValue(false);

    expect(await processor.process(input)).toBe('SKIPPED');
    expect(tx.outbox.enqueue).not.toHaveBeenCalled();
    expect(eventTypes(tx)).toEqual(['PAYMENT_STARTED']);
  });

  it('requests compensation instead of fulfillment when cancellation arrived during payment', async () => {
    const { tx, gateway, processor } = setup();
    arrangeFreshOrder(tx, { cancelRequested: true });
    gateway.charge.mockResolvedValue({ kind: 'SUCCEEDED', transactionId: 'txn_1' });

    expect(await processor.process(input)).toBe('PAID');
    const types = tx.outbox.enqueue.mock.calls.map((c) => c[0].type);
    expect(types).toEqual(['order.compensation_requested']);
  });

  it('cancels the order when the payment fails after a cancellation request', async () => {
    const { tx, gateway, processor } = setup();
    arrangeFreshOrder(tx, { cancelRequested: true });
    gateway.charge.mockResolvedValue({ kind: 'DECLINED', reason: 'no funds' });

    expect(await processor.process(input)).toBe('CANCELLED');
    expect(tx.orders.transition).toHaveBeenLastCalledWith({
      orderId: 'o1',
      to: 'CANCELLED',
      from: ['PAYMENT_FAILED'],
    });
    expect(eventTypes(tx)).toEqual(['PAYMENT_STARTED', 'PAYMENT_FAILED', 'ORDER_CANCELLED']);
  });

  it('dead-letters messages for orders that do not exist', async () => {
    const { tx, processor } = setup();
    tx.orders.lockHeader.mockResolvedValue(null);
    await expect(processor.process(input)).rejects.toThrow(NonRetryableError);
  });
});

describe('PaymentProcessor.reconcile', () => {
  const reconcileInput = { ...input, attempt: 0 };

  function arrange(tx: ReturnType<typeof makeTx>) {
    tx.payments.findByOrderId.mockResolvedValue(payment('UNKNOWN'));
    tx.payments.lockByOrderId.mockResolvedValue(payment('UNKNOWN'));
    tx.orders.lockHeader.mockResolvedValue(order('PAYMENT_UNKNOWN'));
  }

  it('completes the order when the provider confirms the charge', async () => {
    const { tx, gateway, processor } = setup();
    arrange(tx);
    gateway.lookup.mockResolvedValue({ kind: 'SUCCEEDED', transactionId: 'txn_1' });

    expect(await processor.reconcile(reconcileInput)).toBe('PAID');
    expect(gateway.lookup).toHaveBeenCalledWith('pay_o1_1');
    expect(gateway.charge).not.toHaveBeenCalled();
    expect(eventTypes(tx)).toEqual(['PAYMENT_RECONCILED', 'PAYMENT_SUCCEEDED']);
    expect(tx.orders.transition).toHaveBeenLastCalledWith({
      orderId: 'o1',
      to: 'PAID',
      from: ['PAYMENT_UNKNOWN'],
    });
  });

  it('fails the order when the provider reports a decline', async () => {
    const { tx, gateway, processor } = setup();
    arrange(tx);
    gateway.lookup.mockResolvedValue({ kind: 'DECLINED', reason: 'declined later' });
    expect(await processor.reconcile(reconcileInput)).toBe('FAILED');
  });

  it('retries later while the provider is still pending, without writing anything', async () => {
    const { tx, uow, gateway, processor } = setup();
    arrange(tx);
    gateway.lookup.mockResolvedValue({ kind: 'PENDING' });

    await expect(processor.reconcile(reconcileInput)).rejects.toThrow(PaymentStillPendingError);
    expect(uow.run).toHaveBeenCalledTimes(1);
  });

  it('only treats NOT_FOUND as a decline after the grace attempts', async () => {
    const early = setup();
    arrange(early.tx);
    early.gateway.lookup.mockResolvedValue({ kind: 'NOT_FOUND' });
    await expect(early.processor.reconcile({ ...reconcileInput, attempt: 1 })).rejects.toThrow(
      PaymentStillPendingError,
    );

    const late = setup();
    arrange(late.tx);
    late.gateway.lookup.mockResolvedValue({ kind: 'NOT_FOUND' });
    expect(await late.processor.reconcile({ ...reconcileInput, attempt: 2 })).toBe('FAILED');
  });

  it('skips payments that are no longer UNKNOWN without calling the provider', async () => {
    const { tx, gateway, processor } = setup();
    tx.payments.findByOrderId.mockResolvedValue(payment('SUCCEEDED'));
    expect(await processor.reconcile(reconcileInput)).toBe('SKIPPED');
    expect(gateway.lookup).not.toHaveBeenCalled();
  });
});

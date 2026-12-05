import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { PrismaUnitOfWork } from '../../src/infrastructure/database/prisma-unit-of-work';
import {
  PaymentProcessor,
  PaymentStillPendingError,
} from '../../src/modules/payments/application/payment-processor';
import { SimulatedPaymentGateway } from '../../src/modules/payments/infrastructure/simulated-payment-gateway';
import { createTestPrisma, resetDatabase } from './support/db';
import { createOrder, createProduct } from './support/fixtures';

jest.setTimeout(30_000);

describe('payment processing (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let processor: PaymentProcessor;

  beforeAll(() => {
    prisma = createTestPrisma();
    processor = new PaymentProcessor(
      new PrismaUnitOfWork(prisma),
      new SimulatedPaymentGateway(prisma),
      { now: () => new Date() },
      { PAYMENT_TIMEOUT_MS: 3000 },
    );
  });
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  async function pendingOrder(paymentReference?: string) {
    const product = await createProduct(prisma, { stock: 5 });
    return createOrder(prisma, {
      status: 'PENDING',
      ...(paymentReference ? { paymentReference } : {}),
      lines: [{ productId: product.id, quantity: 1 }],
    });
  }

  const pay = (orderId: string, messageId: string = randomUUID()) =>
    processor.process({ orderId, messageId, correlationId: 'corr' });
  const reconcile = (orderId: string) =>
    processor.reconcile({ orderId, messageId: randomUUID(), correlationId: 'corr', attempt: 0 });

  const outboxTypes = async () =>
    (await prisma.outboxEvent.findMany({ orderBy: { createdAt: 'asc' } })).map((row) => row.type);
  const eventTypes = async (orderId: string) =>
    (await prisma.orderEvent.findMany({ where: { orderId }, orderBy: { id: 'asc' } })).map(
      (row) => row.type,
    );
  const orderOf = (orderId: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const paymentOf = (orderId: string) => prisma.payment.findUniqueOrThrow({ where: { orderId } });

  it('charges once and moves the order to PAID', async () => {
    const order = await pendingOrder();
    expect(await pay(order.id)).toBe('PAID');

    expect((await orderOf(order.id)).status).toBe('PAID');
    const payment = await paymentOf(order.id);
    expect(payment).toMatchObject({ status: 'SUCCEEDED', amountMinor: 1000n, attempts: 1 });
    expect(payment.succeededAt).not.toBeNull();
    expect(await outboxTypes()).toEqual(['payment.succeeded']);
    expect(await eventTypes(order.id)).toEqual(['PAYMENT_STARTED', 'PAYMENT_SUCCEEDED']);
  });

  it('records a decline as PAYMENT_FAILED and announces nothing', async () => {
    const order = await pendingOrder('FAIL-123');
    expect(await pay(order.id)).toBe('FAILED');

    const row = await orderOf(order.id);
    expect(row.status).toBe('PAYMENT_FAILED');
    expect(row.failureReason).toBe('Card declined (simulated)');
    expect((await paymentOf(order.id)).status).toBe('FAILED');
    expect(await outboxTypes()).toEqual([]);
  });

  it('never double-charges when the same message is delivered many times at once', async () => {
    const order = await pendingOrder();
    const messageId = randomUUID();
    const results = await Promise.all(Array.from({ length: 8 }, () => pay(order.id, messageId)));

    expect(results.filter((r) => r === 'PAID')).toHaveLength(1);
    for (const r of results.filter((x) => x !== 'PAID'))
      expect(['DUPLICATE', 'SKIPPED']).toContain(r);

    expect(await prisma.simulatedProviderCharge.count()).toBe(1);
    expect(await prisma.payment.count()).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { type: 'payment.succeeded' } })).toBe(1);
    const types = await eventTypes(order.id);
    expect(types.filter((t) => t === 'PAYMENT_SUCCEEDED')).toHaveLength(1);
    expect(types.filter((t) => t === 'PAYMENT_STARTED')).toHaveLength(1);
  });

  it('stays exactly-once when the order is re-announced under different message ids', async () => {
    const order = await pendingOrder();
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(order.id)));

    expect(results.filter((r) => r === 'PAID')).toHaveLength(1);
    expect(await prisma.simulatedProviderCharge.count()).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { type: 'payment.succeeded' } })).toBe(1);
    expect((await orderOf(order.id)).status).toBe('PAID');
  });

  it('resolves a lost response through reconciliation without charging again', async () => {
    const order = await pendingOrder('slow-TIMEOUT');
    expect(await pay(order.id)).toBe('UNKNOWN');

    expect((await orderOf(order.id)).status).toBe('PAYMENT_UNKNOWN');
    expect((await paymentOf(order.id)).status).toBe('UNKNOWN');
    const announcement = await prisma.outboxEvent.findFirstOrThrow({
      where: { type: 'payment.unknown' },
    });
    expect(announcement.availableAt.getTime()).toBeGreaterThan(Date.now());

    await expect(reconcile(order.id)).rejects.toThrow(PaymentStillPendingError);
    expect((await orderOf(order.id)).status).toBe('PAYMENT_UNKNOWN');

    expect(await reconcile(order.id)).toBe('PAID');
    expect((await orderOf(order.id)).status).toBe('PAID');
    expect((await paymentOf(order.id)).status).toBe('SUCCEEDED');
    expect(await prisma.simulatedProviderCharge.count()).toBe(1);
    expect(await outboxTypes()).toEqual(['payment.unknown', 'payment.succeeded']);
    expect(await eventTypes(order.id)).toEqual([
      'PAYMENT_STARTED',
      'PAYMENT_UNKNOWN',
      'PAYMENT_RECONCILED',
      'PAYMENT_SUCCEEDED',
    ]);
  });

  it('reconciles a lost response that turns out to be a decline', async () => {
    const order = await pendingOrder('TIMEOUT-FAIL');
    expect(await pay(order.id)).toBe('UNKNOWN');
    await expect(reconcile(order.id)).rejects.toThrow(PaymentStillPendingError);

    expect(await reconcile(order.id)).toBe('FAILED');
    expect((await orderOf(order.id)).status).toBe('PAYMENT_FAILED');
    expect((await paymentOf(order.id)).status).toBe('FAILED');
  });

  it('requests compensation instead of fulfillment when cancellation arrived while the charge was in flight', async () => {
    const product = await createProduct(prisma, { stock: 5 });
    const order = await createOrder(prisma, {
      status: 'PAYMENT_PROCESSING',
      cancelRequested: true,
      lines: [{ productId: product.id, quantity: 1 }],
    });
    await prisma.payment.create({
      data: {
        orderId: order.id,
        amountMinor: 1000n,
        currency: 'USD',
        providerReference: `pay_${order.id}_1`,
        attempts: 1,
      },
    });

    expect(await pay(order.id)).toBe('PAID');
    expect((await orderOf(order.id)).status).toBe('PAID');
    expect(await outboxTypes()).toEqual(['order.compensation_requested']);
  });
});

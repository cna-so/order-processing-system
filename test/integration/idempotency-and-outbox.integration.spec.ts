import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { PrismaUnitOfWork } from '../../src/infrastructure/database/prisma-unit-of-work';
import { MESSAGE_TYPES } from '../../src/modules/messaging/contracts/message-types';
import { Money } from '../../src/shared/domain/money';
import { createTestPrisma, resetDatabase } from './support/db';
import { createProduct } from './support/fixtures';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

describe('idempotency keys (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let uow: PrismaUnitOfWork;

  beforeAll(() => {
    prisma = createTestPrisma();
    uow = new PrismaUnitOfWork(prisma);
  });
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  function placeOrderTx(
    productId: string,
    key: string,
    requestHash = HASH_A,
    failAfterBegin = false,
  ) {
    const price = Money.of(1000n, 'USD');
    return uow.run(async (tx) => {
      const begin = await tx.idempotency.begin({ customerId: 'c1', key, requestHash });
      if (begin.kind === 'EXISTING') {
        if (!begin.orderId) throw new Error('key exists without an order');
        return { orderId: begin.orderId, created: false, storedHash: begin.requestHash };
      }
      const { order } = await tx.orders.insert({
        customerId: 'c1',
        total: price,
        paymentReference: null,
        items: [
          {
            productId,
            productName: 'x',
            productType: 'PHYSICAL',
            quantity: 1,
            unitPrice: price,
            lineTotal: price,
          },
        ],
      });
      await tx.idempotency.attachOrder(begin.keyId, order.id);
      if (failAfterBegin) throw new Error('simulated crash before commit');
      return { orderId: order.id, created: true, storedHash: requestHash };
    });
  }

  it('creates exactly one order for 20 concurrent requests with the same key', async () => {
    const product = await createProduct(prisma, { stock: 5 });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => placeOrderTx(product.id, 'key-1')),
    );

    expect(new Set(results.map((r) => r.orderId)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await prisma.order.count()).toBe(1);
    expect(await prisma.idempotencyKey.count()).toBe(1);
  });

  it('exposes the stored request hash so a different body can be rejected', async () => {
    const product = await createProduct(prisma, { stock: 5 });
    await placeOrderTx(product.id, 'key-2', HASH_A);
    const replay = await placeOrderTx(product.id, 'key-2', HASH_B);

    expect(replay.created).toBe(false);
    expect(replay.storedHash).toBe(HASH_A);
  });

  it('forgets the key when the creating transaction rolls back', async () => {
    const product = await createProduct(prisma, { stock: 5 });
    await expect(placeOrderTx(product.id, 'key-3', HASH_A, true)).rejects.toThrow(
      'simulated crash',
    );
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.idempotencyKey.count()).toBe(0);

    const retry = await placeOrderTx(product.id, 'key-3');
    expect(retry.created).toBe(true);
  });
});

describe('outbox and inbox (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let uow: PrismaUnitOfWork;

  beforeAll(() => {
    prisma = createTestPrisma();
    uow = new PrismaUnitOfWork(prisma);
  });
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  async function enqueue(count: number): Promise<string[]> {
    return uow.run(async (tx) => {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const orderId = randomUUID();
        ids.push(
          await tx.outbox.enqueue({
            aggregateId: orderId,
            type: MESSAGE_TYPES.ORDER_CREATED,
            payload: { orderId },
            correlationId: randomUUID(),
          }),
        );
      }
      return ids;
    });
  }

  it('hands each message to exactly one of several concurrent relays', async () => {
    const ids = await enqueue(25);
    const batches = await Promise.all(
      Array.from({ length: 5 }, () =>
        uow.run((tx) => tx.outbox.claimBatch({ limit: 10, leaseMs: 60_000 })),
      ),
    );
    const claimed = batches.flat().map((m) => m.id);

    expect(claimed).toHaveLength(25);
    expect(new Set(claimed).size).toBe(25);
    expect(new Set(claimed)).toEqual(new Set(ids));
  });

  it('does not re-deliver a leased message until the lease expires', async () => {
    const [id] = await enqueue(1);
    expect(await uow.run((tx) => tx.outbox.claimBatch({ limit: 5, leaseMs: 60_000 }))).toHaveLength(
      1,
    );
    expect(await uow.run((tx) => tx.outbox.claimBatch({ limit: 5, leaseMs: 60_000 }))).toHaveLength(
      0,
    );

    await prisma.outboxEvent.update({
      where: { id: id! },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    const again = await uow.run((tx) => tx.outbox.claimBatch({ limit: 5, leaseMs: 60_000 }));
    expect(again.map((m) => m.id)).toEqual([id]);
    expect(again[0]!.attempts).toBe(2);
  });

  it('stops delivering published messages and delays failed ones', async () => {
    const [published, failed] = await enqueue(2);
    await uow.run(async (tx) => {
      await tx.outbox.markPublished(published!);
      await tx.outbox.markFailed({ id: failed!, error: 'broker down', retryDelayMs: 60_000 });
    });

    expect(await uow.run((tx) => tx.outbox.claimBatch({ limit: 10, leaseMs: 1000 }))).toHaveLength(
      0,
    );
    expect(await uow.run((tx) => tx.outbox.countPending())).toBe(1);
  });

  it('records a consumed message only once, even under concurrency', async () => {
    const messageId = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        uow.run((tx) => tx.inbox.tryRecord('payment.process', messageId)),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await uow.run((tx) => tx.inbox.tryRecord('fulfillment.process', messageId))).toBe(true);
  });
});

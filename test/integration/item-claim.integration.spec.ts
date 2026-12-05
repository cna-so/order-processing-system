import type { PrismaClient } from '@prisma/client';
import { PrismaUnitOfWork } from '../../src/infrastructure/database/prisma-unit-of-work';
import { createTestPrisma, resetDatabase } from './support/db';
import { createOrder, createProduct } from './support/fixtures';

describe('order item claims and leases (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let uow: PrismaUnitOfWork;

  beforeAll(() => {
    prisma = createTestPrisma();
    uow = new PrismaUnitOfWork(prisma);
  });
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  async function setup(
    orderOptions: { cancelRequested?: boolean; status?: 'PAID' | 'FULFILLING' } = {},
  ) {
    const product = await createProduct(prisma, { stock: 5 });
    const order = await createOrder(prisma, {
      lines: [{ productId: product.id, quantity: 1 }],
      ...orderOptions,
    });
    return { order, itemId: order.items[0]!.id };
  }

  const claim = (itemId: string, workerId: string) =>
    uow.run((tx) => tx.items.claim({ itemId, workerId, leaseSeconds: 60 }));

  it('lets exactly one of many concurrent workers claim an item', async () => {
    const { itemId } = await setup();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => claim(itemId, `worker-${i}`)),
    );

    expect(results.filter((r) => r.kind === 'CLAIMED')).toHaveLength(1);
    const rejected = results.filter((r) => r.kind === 'NOT_CLAIMABLE');
    expect(rejected).toHaveLength(9);
    for (const r of rejected) {
      if (r.kind === 'NOT_CLAIMABLE') expect(r.reason).toBe('LOCKED_BY_OTHER');
    }
    const row = await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(row.status).toBe('PROCESSING');
    expect(row.attempts).toBe(1);
    expect(row.fencingToken).toBe(1n);
  });

  it('completes only with the matching worker and fencing token', async () => {
    const { itemId } = await setup();
    const claimed = await claim(itemId, 'worker-a');
    if (claimed.kind !== 'CLAIMED') throw new Error('expected a claim');
    const lease = { itemId, workerId: 'worker-a', fencingToken: claimed.item.fencingToken };

    expect(await uow.run((tx) => tx.items.complete({ ...lease, workerId: 'intruder' }))).toBe(
      false,
    );
    expect(await uow.run((tx) => tx.items.complete({ ...lease, fencingToken: 99n }))).toBe(false);
    expect(await uow.run((tx) => tx.items.complete(lease))).toBe(true);
    expect(await uow.run((tx) => tx.items.complete(lease))).toBe(false);
  });

  it('fences out a stale worker after its lease expired and another worker took over', async () => {
    const { itemId } = await setup();
    const first = await claim(itemId, 'worker-a');
    if (first.kind !== 'CLAIMED') throw new Error('expected a claim');

    await prisma.orderItem.update({
      where: { id: itemId },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    });
    const second = await claim(itemId, 'worker-b');
    if (second.kind !== 'CLAIMED') throw new Error('expected a takeover');

    expect(second.item.fencingToken).toBeGreaterThan(first.item.fencingToken);
    const staleComplete = await uow.run((tx) =>
      tx.items.complete({ itemId, workerId: 'worker-a', fencingToken: first.item.fencingToken }),
    );
    expect(staleComplete).toBe(false);
    const freshComplete = await uow.run((tx) =>
      tx.items.complete({ itemId, workerId: 'worker-b', fencingToken: second.item.fencingToken }),
    );
    expect(freshComplete).toBe(true);
  });

  it('reclaims expired leases back to PENDING for the reaper', async () => {
    const { itemId } = await setup();
    await claim(itemId, 'worker-a');
    await prisma.orderItem.update({
      where: { id: itemId },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    });

    const reclaimed = await uow.run((tx) => tx.items.reclaimExpired(10));
    expect(reclaimed.map((r) => r.itemId)).toEqual([itemId]);
    const row = await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(row.status).toBe('PENDING');
    expect(row.lockedBy).toBeNull();
  });

  it('refuses to claim when the order is not FULFILLING or cancellation was requested', async () => {
    const early = await setup({ status: 'PAID' });
    const notReady = await claim(early.itemId, 'worker-a');
    expect(notReady).toEqual({ kind: 'NOT_CLAIMABLE', reason: 'ORDER_NOT_READY' });

    await resetDatabase(prisma);
    const cancelled = await setup({ cancelRequested: true });
    expect(await claim(cancelled.itemId, 'worker-a')).toEqual({
      kind: 'NOT_CLAIMABLE',
      reason: 'CANCELLED',
    });
  });

  it('releases a failed attempt with a future retry time that blocks early claims', async () => {
    const { itemId } = await setup();
    const claimed = await claim(itemId, 'worker-a');
    if (claimed.kind !== 'CLAIMED') throw new Error('expected a claim');

    const released = await uow.run((tx) =>
      tx.items.release({
        itemId,
        workerId: 'worker-a',
        fencingToken: claimed.item.fencingToken,
        error: 'boom',
        retryAt: new Date(Date.now() + 60_000),
      }),
    );
    expect(released).toBe(true);
    expect(await claim(itemId, 'worker-b')).toEqual({
      kind: 'NOT_CLAIMABLE',
      reason: 'RETRY_NOT_DUE',
    });
  });
});

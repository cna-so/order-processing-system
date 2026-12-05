import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { PrismaUnitOfWork } from '../../src/infrastructure/database/prisma-unit-of-work';
import { ItemFulfillmentService } from '../../src/modules/fulfillment/application/item-fulfillment.service';
import { DigitalItemProcessor } from '../../src/modules/fulfillment/application/processors/digital-item.processor';
import { PhysicalItemProcessor } from '../../src/modules/fulfillment/application/processors/physical-item.processor';
import { SubscriptionItemProcessor } from '../../src/modules/fulfillment/application/processors/subscription-item.processor';
import { StartFulfillmentUseCase } from '../../src/modules/fulfillment/application/start-fulfillment.use-case';
import { ItemNotReadyError } from '../../src/modules/fulfillment/domain/item-processing.errors';
import { createTestPrisma, resetDatabase } from './support/db';
import { createOrder, createProduct } from './support/fixtures';

jest.setTimeout(30_000);

describe('fulfillment under concurrency (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let uow: PrismaUnitOfWork;
  const processors = [
    new DigitalItemProcessor({ uuid: () => randomUUID() }),
    new SubscriptionItemProcessor(),
    new PhysicalItemProcessor(),
  ];
  // PostgreSQL alone must be correct, so these tests run without any Redis lock.
  const noLock = { tryAcquire: async () => ({ status: 'UNAVAILABLE' as const }) };

  beforeAll(() => {
    prisma = createTestPrisma();
    uow = new PrismaUnitOfWork(prisma);
  });
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  const workerService = (workerId: string) =>
    new ItemFulfillmentService(uow, noLock as never, { now: () => new Date() }, processors, {
      WORKER_ID: workerId,
      LEASE_SECONDS: 60,
      MAX_DELIVERY_ATTEMPTS: 5,
    });

  const run = (service: ItemFulfillmentService, orderId: string, itemId: string) =>
    service.process({ orderId, itemId, correlationId: 'corr' });

  it('never oversells when many customers order the last units', async () => {
    const product = await createProduct(prisma, { stock: 3 });
    const orders = await Promise.all(
      Array.from({ length: 12 }, () =>
        createOrder(prisma, { lines: [{ productId: product.id, quantity: 1 }] }),
      ),
    );
    const services = [0, 1, 2, 3].map((n) => workerService(`worker-${n}`));

    const results = await Promise.all(
      orders.map((order, index) =>
        run(services[index % services.length]!, order.id, order.items[0]!.id),
      ),
    );

    expect(results.filter((r) => r.result === 'COMPLETED')).toHaveLength(3);
    expect(results.filter((r) => r.result === 'FAILED')).toHaveLength(9);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { productId: product.id },
    });
    expect(inventory.onHand).toBe(3);
    expect(inventory.reserved).toBe(3);
    expect(await prisma.inventoryReservation.count({ where: { status: 'RESERVED' } })).toBe(3);
    expect(await prisma.shipment.count()).toBe(3);
    expect(await prisma.order.count({ where: { status: 'COMPLETED' } })).toBe(3);
    expect(await prisma.order.count({ where: { status: 'FAILED' } })).toBe(9);
    const failedItem = await prisma.orderItem.findFirstOrThrow({ where: { status: 'FAILED' } });
    expect(failedItem.lastError).toContain('Not enough stock');
  });

  it('lets exactly one of several workers fulfil the same item', async () => {
    const product = await createProduct(prisma, { type: 'DIGITAL' });
    const order = await createOrder(prisma, {
      lines: [{ productId: product.id, quantity: 1, type: 'DIGITAL' }],
    });
    const itemId = order.items[0]!.id;

    const settled = await Promise.allSettled(
      Array.from({ length: 6 }, (_, n) => run(workerService(`worker-${n}`), order.id, itemId)),
    );

    const fulfilled = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
    expect(fulfilled.filter((r) => r.result === 'COMPLETED')).toHaveLength(1);
    for (const s of settled) {
      if (s.status === 'rejected') expect(s.reason).toBeInstanceOf(ItemNotReadyError);
      else expect(['COMPLETED', 'SKIPPED']).toContain(s.value.result);
    }

    expect(await prisma.digitalEntitlement.count()).toBe(1);
    expect(await prisma.orderEvent.count({ where: { type: 'ITEM_COMPLETED' } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'COMPLETED',
    );
  });

  it('recovers an item whose worker crashed and fences the stale worker out', async () => {
    const product = await createProduct(prisma, { type: 'DIGITAL' });
    const order = await createOrder(prisma, {
      lines: [{ productId: product.id, quantity: 1, type: 'DIGITAL' }],
    });
    const itemId = order.items[0]!.id;

    // "worker-crashed" claims the item and dies before doing any work.
    const claimed = await uow.run((tx) =>
      tx.items.claim({ itemId, workerId: 'worker-crashed', leaseSeconds: 60 }),
    );
    if (claimed.kind !== 'CLAIMED') throw new Error('expected a claim');
    const staleLease = {
      itemId,
      workerId: 'worker-crashed',
      fencingToken: claimed.item.fencingToken,
    };

    // While the lease is valid nobody else may take the item.
    await expect(run(workerService('rescuer'), order.id, itemId)).rejects.toThrow(
      ItemNotReadyError,
    );

    await prisma.orderItem.update({
      where: { id: itemId },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    });
    const rescued = await run(workerService('rescuer'), order.id, itemId);
    expect(rescued.result).toBe('COMPLETED');

    const row = await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(row).toMatchObject({
      status: 'COMPLETED',
      attempts: 2,
      fencingToken: 2n,
      lockedBy: null,
    });
    expect(await prisma.digitalEntitlement.count()).toBe(1);

    // The crashed worker wakes up late: its token is stale, so it cannot complete anything.
    expect(await uow.run((tx) => tx.items.complete(staleLease))).toBe(false);
    expect(await prisma.digitalEntitlement.count()).toBe(1);
  });

  it('keeps completed items when another item fails and reports PARTIALLY_FULFILLED', async () => {
    const digital = await createProduct(prisma, { type: 'DIGITAL' });
    const physical = await createProduct(prisma, { stock: 0 });
    const order = await createOrder(prisma, {
      lines: [
        { productId: digital.id, quantity: 1, type: 'DIGITAL' },
        { productId: physical.id, quantity: 1 },
      ],
    });

    await Promise.all(
      order.items.map((item, index) => run(workerService(`worker-${index}`), order.id, item.id)),
    );

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.status).toBe('PARTIALLY_FULFILLED');
    expect(row.failureReason).toContain('Not enough stock');
    const statuses = (await prisma.orderItem.findMany({ where: { orderId: order.id } })).map(
      (i) => i.status,
    );
    expect(statuses.sort()).toEqual(['COMPLETED', 'FAILED']);
    expect(await prisma.digitalEntitlement.count()).toBe(1);
    expect(await prisma.inventoryReservation.count()).toBe(0);
    expect(await prisma.orderEvent.count({ where: { type: 'ORDER_PARTIALLY_FULFILLED' } })).toBe(1);
  });

  it('announces each item exactly once however often payment.succeeded is delivered', async () => {
    const product = await createProduct(prisma, { stock: 10 });
    const other = await createProduct(prisma, { stock: 10 });
    const order = await createOrder(prisma, {
      status: 'PAID',
      lines: [
        { productId: product.id, quantity: 1 },
        { productId: other.id, quantity: 2 },
      ],
    });
    const starter = new StartFulfillmentUseCase(uow);
    const sameMessage = randomUUID();

    const results = await Promise.all([
      ...Array.from({ length: 3 }, () =>
        starter.execute({ orderId: order.id, messageId: sameMessage, correlationId: 'corr' }),
      ),
      ...Array.from({ length: 3 }, () =>
        starter.execute({ orderId: order.id, messageId: randomUUID(), correlationId: 'corr' }),
      ),
    ]);

    expect(results.filter((r) => r === 'STARTED')).toHaveLength(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'FULFILLING',
    );
    const announced = await prisma.outboxEvent.findMany({
      where: { type: 'item.process_requested' },
    });
    expect(announced).toHaveLength(2);
    expect(new Set(announced.map((m) => (m.payload as { itemId: string }).itemId))).toEqual(
      new Set(order.items.map((item) => item.id)),
    );
  });
});

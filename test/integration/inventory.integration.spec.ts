import type { PrismaClient } from '@prisma/client';
import { PrismaUnitOfWork } from '../../src/infrastructure/database/prisma-unit-of-work';
import { createTestPrisma, resetDatabase } from './support/db';
import { createOrder, createProduct } from './support/fixtures';

describe('inventory reservation (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let uow: PrismaUnitOfWork;

  beforeAll(() => {
    prisma = createTestPrisma();
    uow = new PrismaUnitOfWork(prisma);
  });
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  async function itemFor(productId: string, quantity: number): Promise<string> {
    const order = await createOrder(prisma, { lines: [{ productId, quantity }] });
    return order.items[0]!.id;
  }

  it('never oversells when many buyers race for the last units', async () => {
    const product = await createProduct(prisma, { stock: 3 });
    const itemIds: string[] = [];
    for (let i = 0; i < 10; i += 1) itemIds.push(await itemFor(product.id, 1));

    const results = await Promise.all(
      itemIds.map((orderItemId) =>
        uow.run((tx) => tx.inventory.reserve({ orderItemId, productId: product.id, quantity: 1 })),
      ),
    );

    expect(results.filter((r) => r === 'RESERVED')).toHaveLength(3);
    expect(results.filter((r) => r === 'INSUFFICIENT_STOCK')).toHaveLength(7);
    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { productId: product.id },
    });
    expect(inventory.reserved).toBe(3);
    expect(await prisma.inventoryReservation.count()).toBe(3);
  });

  it('keeps reserved equal to the sum of active reservations and never above on_hand', async () => {
    const product = await createProduct(prisma, { stock: 10 });
    const quantities = [1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3, 4, 1, 2];
    const itemIds: string[] = [];
    for (const q of quantities) itemIds.push(await itemFor(product.id, q));

    await Promise.all(
      itemIds.map((orderItemId, index) =>
        uow.run((tx) =>
          tx.inventory.reserve({
            orderItemId,
            productId: product.id,
            quantity: quantities[index]!,
          }),
        ),
      ),
    );

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { productId: product.id },
    });
    const sum = await prisma.inventoryReservation.aggregate({
      _sum: { quantity: true },
      where: { status: 'RESERVED' },
    });
    expect(inventory.reserved).toBe(sum._sum.quantity ?? 0);
    expect(inventory.reserved).toBeLessThanOrEqual(inventory.onHand);
  });

  it('is idempotent per order item', async () => {
    const product = await createProduct(prisma, { stock: 5 });
    const orderItemId = await itemFor(product.id, 2);
    const reserve = () =>
      uow.run((tx) => tx.inventory.reserve({ orderItemId, productId: product.id, quantity: 2 }));

    expect(await reserve()).toBe('RESERVED');
    expect(await reserve()).toBe('ALREADY_RESERVED');
    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { productId: product.id },
    });
    expect(inventory.reserved).toBe(2);
  });

  it('releases stock exactly once and allows the item to reserve again', async () => {
    const product = await createProduct(prisma, { stock: 1 });
    const orderItemId = await itemFor(product.id, 1);
    const reserve = () =>
      uow.run((tx) => tx.inventory.reserve({ orderItemId, productId: product.id, quantity: 1 }));
    const release = () => uow.run((tx) => tx.inventory.releaseForItem(orderItemId));

    expect(await reserve()).toBe('RESERVED');
    expect(await release()).toBe(true);
    expect(await release()).toBe(false);
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { productId: product.id } })).reserved,
    ).toBe(0);

    expect(await reserve()).toBe('RESERVED');
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { productId: product.id } })).reserved,
    ).toBe(1);
  });
});

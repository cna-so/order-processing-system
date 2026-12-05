import type { PrismaClient } from '@prisma/client';
import { PrismaUnitOfWork } from '../../src/infrastructure/database/prisma-unit-of-work';
import { PrismaProductStockReader } from '../../src/modules/products/infrastructure/prisma-product-stock.reader';
import { createTestPrisma, resetDatabase } from './support/db';
import { createOrder, createProduct } from './support/fixtures';

describe('product stock reader (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let uow: PrismaUnitOfWork;
  let reader: PrismaProductStockReader;

  beforeAll(() => {
    prisma = createTestPrisma();
    uow = new PrismaUnitOfWork(prisma);
    reader = new PrismaProductStockReader(prisma);
  });
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  it('reports on hand, reserved and available for physical products', async () => {
    const product = await createProduct(prisma, { stock: 10 });
    const stock = await reader.findByProductIds([product.id]);
    expect(stock.get(product.id)).toEqual({ onHand: 10, reserved: 0, available: 10 });
  });

  it('reflects a reservation made through the inventory repository', async () => {
    const product = await createProduct(prisma, { stock: 5 });
    const order = await createOrder(prisma, { lines: [{ productId: product.id, quantity: 2 }] });
    await uow.run((tx) =>
      tx.inventory.reserve({
        orderItemId: order.items[0]!.id,
        productId: product.id,
        quantity: 2,
      }),
    );
    const stock = await reader.findByProductIds([product.id]);
    expect(stock.get(product.id)).toEqual({ onHand: 5, reserved: 2, available: 3 });
  });

  it('omits products that have no inventory row', async () => {
    const digital = await createProduct(prisma, { type: 'DIGITAL' });
    const stock = await reader.findByProductIds([digital.id]);
    expect(stock.has(digital.id)).toBe(false);
  });

  it('returns an empty map for no ids', async () => {
    expect((await reader.findByProductIds([])).size).toBe(0);
  });
});

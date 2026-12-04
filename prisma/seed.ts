import { Prisma, PrismaClient } from '@prisma/client';
import { SEED_PRODUCTS } from './seed-data';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  for (const product of SEED_PRODUCTS) {
    const data = {
      sku: product.sku,
      name: product.name,
      type: product.type,
      priceMinor: product.priceMinor,
      currency: product.currency,
      subscriptionDays: product.subscriptionDays ?? null,
      digitalMetadata: product.digitalMetadata ?? Prisma.JsonNull,
      active: true,
    };

    await prisma.product.upsert({
      where: { id: product.id },
      create: { id: product.id, ...data },
      update: data,
    });

    if (product.type === 'PHYSICAL') {
      // `update: {}` keeps live stock untouched when the seed is re-run.
      await prisma.inventory.upsert({
        where: { productId: product.id },
        create: { productId: product.id, onHand: product.stock ?? 0, reserved: 0 },
        update: {},
      });
    }
  }

  const count = await prisma.product.count();
  console.log(`Seed complete: ${count} products`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

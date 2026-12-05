import { randomUUID } from 'node:crypto';
import type { OrderStatus, PrismaClient, ProductType } from '@prisma/client';

export async function createProduct(
  prisma: PrismaClient,
  options: { type?: ProductType; stock?: number; priceMinor?: bigint } = {},
) {
  const type = options.type ?? 'PHYSICAL';
  return prisma.product.create({
    data: {
      sku: `T-${randomUUID()}`,
      name: 'Test product',
      type,
      priceMinor: options.priceMinor ?? 1000n,
      currency: 'USD',
      ...(type === 'SUBSCRIPTION' ? { subscriptionDays: 30 } : {}),
      ...(type === 'PHYSICAL' ? { inventory: { create: { onHand: options.stock ?? 0 } } } : {}),
    },
  });
}

export async function createOrder(
  prisma: PrismaClient,
  options: {
    status?: OrderStatus;
    cancelRequested?: boolean;
    paymentReference?: string;
    lines: { productId: string; quantity: number; type?: ProductType }[];
  },
) {
  const unit = 1000n;
  const total = options.lines.reduce((sum, l) => sum + unit * BigInt(l.quantity), 0n);
  return prisma.order.create({
    data: {
      customerId: 'cust-test',
      currency: 'USD',
      totalMinor: total,
      status: options.status ?? 'FULFILLING',
      cancelRequested: options.cancelRequested ?? false,
      ...(options.paymentReference !== undefined
        ? { paymentReference: options.paymentReference }
        : {}),
      items: {
        create: options.lines.map((l) => ({
          productId: l.productId,
          productName: 'Test product',
          productType: l.type ?? ('PHYSICAL' as const),
          quantity: l.quantity,
          unitPriceMinor: unit,
          lineTotalMinor: unit * BigInt(l.quantity),
        })),
      },
    },
    include: { items: true },
  });
}

import { PrismaClient } from '@prisma/client';

export function createTestPrisma(): PrismaClient {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is required: integration tests TRUNCATE tables, use a dedicated database.',
    );
  }
  if (url === process.env.DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL must differ from DATABASE_URL');
  }
  return new PrismaClient({ datasourceUrl: url });
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(`
    TRUNCATE order_events, outbox_events, processed_messages, idempotency_keys,
             subscription_grants, subscriptions, digital_entitlements, shipments,
             inventory_reservations, payments, simulated_provider_charges,
             order_items, orders, inventory, products
    RESTART IDENTITY CASCADE`);
}

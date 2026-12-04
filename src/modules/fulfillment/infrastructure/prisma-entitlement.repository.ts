import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type { EntitlementRepository } from '../application/ports/entitlement.repository';

export class PrismaEntitlementRepository implements EntitlementRepository {
  constructor(private readonly db: PrismaTx) {}

  async grant(input: {
    orderItemId: string;
    customerId: string;
    productId: string;
    accessKey: string;
  }): Promise<{ entitlementId: string; created: boolean }> {
    const inserted = await this.db.$queryRaw<{ id: string }[]>`
      INSERT INTO digital_entitlements (order_item_id, customer_id, product_id, access_key)
      VALUES (${input.orderItemId}::uuid, ${input.customerId}, ${input.productId}::uuid, ${input.accessKey})
      ON CONFLICT (order_item_id) DO NOTHING
      RETURNING id`;
    const created = inserted[0];
    if (created) return { entitlementId: created.id, created: true };

    const existing = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM digital_entitlements WHERE order_item_id = ${input.orderItemId}::uuid`;
    const row = existing[0];
    if (!row) throw new Error('Entitlement vanished after conflict');
    return { entitlementId: row.id, created: false };
  }

  async revokeForItem(orderItemId: string): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      UPDATE digital_entitlements SET status = 'REVOKED', revoked_at = now()
      WHERE order_item_id = ${orderItemId}::uuid AND status = 'ACTIVE'`;
    return affected > 0;
  }
}

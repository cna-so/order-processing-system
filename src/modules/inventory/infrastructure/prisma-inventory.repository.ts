import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type {
  InventoryRepository,
  ReserveResult,
} from '../application/ports/inventory.repository';

export class PrismaInventoryRepository implements InventoryRepository {
  constructor(private readonly db: PrismaTx) {}

  async reserve(input: {
    orderItemId: string;
    productId: string;
    quantity: number;
  }): Promise<ReserveResult> {
    // Insert (or revive a RELEASED row) first: UNIQUE(order_item_id) makes this idempotent.
    const registered = await this.db.$executeRaw`
      INSERT INTO inventory_reservations (order_item_id, product_id, quantity)
      VALUES (${input.orderItemId}::uuid, ${input.productId}::uuid, ${input.quantity})
      ON CONFLICT (order_item_id) DO UPDATE
        SET status = 'RESERVED', released_at = NULL, quantity = EXCLUDED.quantity
        WHERE inventory_reservations.status = 'RELEASED'`;
    if (registered === 0) return 'ALREADY_RESERVED';

    // Atomic guard: concurrent buyers queue on the row lock and re-check this predicate
    // against the freshly updated row (READ COMMITTED), so the last unit goes to exactly one.
    const updated = await this.db.$executeRaw`
      UPDATE inventory
      SET reserved = reserved + ${input.quantity}, updated_at = now()
      WHERE product_id = ${input.productId}::uuid AND on_hand - reserved >= ${input.quantity}`;
    if (updated === 0) {
      await this.db.$executeRaw`
        DELETE FROM inventory_reservations WHERE order_item_id = ${input.orderItemId}::uuid`;
      return 'INSUFFICIENT_STOCK';
    }
    return 'RESERVED';
  }

  async releaseForItem(orderItemId: string): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      WITH released AS (
        UPDATE inventory_reservations
        SET status = 'RELEASED', released_at = now()
        WHERE order_item_id = ${orderItemId}::uuid AND status = 'RESERVED'
        RETURNING product_id, quantity
      )
      UPDATE inventory AS i
      SET reserved = i.reserved - r.quantity, updated_at = now()
      FROM released AS r
      WHERE i.product_id = r.product_id`;
    return affected > 0;
  }

  async findAvailability(productIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (productIds.length === 0) return new Map();
    const ids = [...productIds];
    const rows = await this.db.$queryRaw<{ product_id: string; available: number }[]>`
      SELECT product_id, (on_hand - reserved) AS available
      FROM inventory
      WHERE product_id::text = ANY(${ids}::text[])`;
    return new Map(rows.map((row) => [row.product_id, row.available]));
  }
}

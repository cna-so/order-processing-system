import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type {
  ProductStock,
  ProductStockReader,
} from '../application/ports/product-stock.reader';

export class PrismaProductStockReader implements ProductStockReader {
  constructor(private readonly db: PrismaTx) {}

  async findByProductIds(productIds: readonly string[]): Promise<ReadonlyMap<string, ProductStock>> {
    if (productIds.length === 0) return new Map<string, ProductStock>();
    const rows = await this.db.inventory.findMany({
      where: { productId: { in: [...productIds] } },
      select: { productId: true, onHand: true, reserved: true },
    });
    return new Map<string, ProductStock>(
      rows.map((row): [string, ProductStock] => [
        row.productId,
        { onHand: row.onHand, reserved: row.reserved, available: row.onHand - row.reserved },
      ]),
    );
  }
}

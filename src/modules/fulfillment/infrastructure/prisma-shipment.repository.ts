import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type { ShipmentRepository } from '../application/ports/shipment.repository';

export class PrismaShipmentRepository implements ShipmentRepository {
  constructor(private readonly db: PrismaTx) {}

  async create(input: {
    orderItemId: string;
    orderId: string;
    trackingNumber: string;
  }): Promise<{ shipmentId: string; created: boolean }> {
    const inserted = await this.db.$queryRaw<{ id: string }[]>`
      INSERT INTO shipments (order_item_id, order_id, tracking_number)
      VALUES (${input.orderItemId}::uuid, ${input.orderId}::uuid, ${input.trackingNumber})
      ON CONFLICT (order_item_id) DO NOTHING
      RETURNING id`;
    const created = inserted[0];
    if (created) return { shipmentId: created.id, created: true };

    const existing = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM shipments WHERE order_item_id = ${input.orderItemId}::uuid`;
    const row = existing[0];
    if (!row) throw new Error('Shipment vanished after conflict');
    return { shipmentId: row.id, created: false };
  }

  async cancelForItem(orderItemId: string): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      UPDATE shipments SET status = 'CANCELLED', cancelled_at = now()
      WHERE order_item_id = ${orderItemId}::uuid AND status = 'CREATED'`;
    return affected > 0;
  }
}

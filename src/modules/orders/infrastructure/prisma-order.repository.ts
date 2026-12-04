import { Prisma } from '@prisma/client';
import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import { ITEM_COLUMNS, ORDER_COLUMNS } from '../../../infrastructure/database/sql-fragments';
import {
  toItemSnapshot,
  toOrderHeader,
  type ItemRow,
  type OrderRow,
} from '../../../infrastructure/database/rows';
import type { OrderRepository } from '../application/ports/order.repository';
import type { NewOrder, OrderHeader, OrderItemSnapshot } from '../domain/order';
import { ORDER_STATE_MACHINE, type OrderStatus } from '../domain/order-status';

export class PrismaOrderRepository implements OrderRepository {
  constructor(private readonly db: PrismaTx) {}

  async insert(order: NewOrder): Promise<{ order: OrderHeader; items: OrderItemSnapshot[] }> {
    const created = await this.db.order.create({
      data: {
        customerId: order.customerId,
        currency: order.total.currency,
        totalMinor: order.total.amountMinor,
        paymentReference: order.paymentReference,
        items: {
          create: order.items.map((item) => ({
            productId: item.productId,
            productName: item.productName,
            productType: item.productType,
            quantity: item.quantity,
            unitPriceMinor: item.unitPrice.amountMinor,
            lineTotalMinor: item.lineTotal.amountMinor,
          })),
        },
      },
      select: { id: true },
    });
    const header = await this.findHeader(created.id);
    if (!header) throw new Error('Order vanished inside its own transaction');
    return { order: header, items: await this.findItems(created.id) };
  }

  async findHeader(id: string): Promise<OrderHeader | null> {
    const rows = await this.db.$queryRaw<OrderRow[]>(Prisma.sql`
      SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.id = ${id}::uuid`);
    const row = rows[0];
    return row ? toOrderHeader(row) : null;
  }

  async lockHeader(id: string): Promise<OrderHeader | null> {
    const rows = await this.db.$queryRaw<OrderRow[]>(Prisma.sql`
      SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.id = ${id}::uuid FOR UPDATE OF o`);
    const row = rows[0];
    return row ? toOrderHeader(row) : null;
  }

  async findItems(orderId: string): Promise<OrderItemSnapshot[]> {
    const rows = await this.db.$queryRaw<ItemRow[]>(Prisma.sql`
      SELECT ${ITEM_COLUMNS}, o.currency::text AS currency
      FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE i.order_id = ${orderId}::uuid
      ORDER BY i.product_id`);
    return rows.map(toItemSnapshot);
  }

  async transition(input: {
    orderId: string;
    to: OrderStatus;
    from?: readonly OrderStatus[];
    failureReason?: string | null;
  }): Promise<boolean> {
    const from = [...(input.from ?? ORDER_STATE_MACHINE.sourcesOf(input.to))];
    const setReason = input.failureReason !== undefined;
    const reason = input.failureReason ?? null;
    const affected = await this.db.$executeRaw`
      UPDATE orders
      SET status = ${input.to}::order_status,
          version = version + 1,
          updated_at = now(),
          failure_reason = CASE WHEN ${setReason}::boolean THEN ${reason}::text ELSE failure_reason END,
          completed_at = CASE WHEN ${input.to}::text = 'COMPLETED' THEN now() ELSE completed_at END
      WHERE id = ${input.orderId}::uuid
        AND status::text = ANY(${from}::text[])`;
    return affected > 0;
  }

  async markCancelRequested(orderId: string): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      UPDATE orders
      SET cancel_requested = true, version = version + 1, updated_at = now()
      WHERE id = ${orderId}::uuid AND status NOT IN ('COMPLETED', 'CANCELLED')`;
    return affected > 0;
  }
}

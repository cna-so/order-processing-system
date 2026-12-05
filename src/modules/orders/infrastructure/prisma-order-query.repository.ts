import { Prisma } from '@prisma/client';
import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import {
  toItemSnapshot,
  toOrderHeader,
  toPaymentSnapshot,
  type ItemRow,
  type OrderRow,
  type PaymentRow,
} from '../../../infrastructure/database/rows';
import {
  ITEM_COLUMNS,
  ORDER_COLUMNS,
  PAYMENT_COLUMNS,
} from '../../../infrastructure/database/sql-fragments';
import { decodeCursor, encodeCursor } from '../../../shared/application/pagination';
import type { Page } from '../../../shared/application/pagination';
import { Money } from '../../../shared/domain/money';
import type {
  OrderListQuery,
  OrderQueryRepository,
  OrderSummary,
  OrderView,
} from '../application/ports/order-query.repository';
import type { OrderStatus } from '../domain/order-status';

interface SummaryRow {
  id: string;
  customer_id: string;
  status: string;
  currency: string;
  total_minor: bigint;
  item_count: bigint;
  created_at: Date;
  updated_at: Date;
}

export class PrismaOrderQueryRepository implements OrderQueryRepository {
  constructor(private readonly db: PrismaTx) {}

  async findView(orderId: string): Promise<OrderView | null> {
    const orders = await this.db.$queryRaw<OrderRow[]>(Prisma.sql`
      SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.id = ${orderId}::uuid`);
    const orderRow = orders[0];
    if (!orderRow) return null;

    const [items, payments, shipments, entitlements] = await Promise.all([
      this.db.$queryRaw<ItemRow[]>(Prisma.sql`
        SELECT ${ITEM_COLUMNS}, o.currency::text AS currency
        FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE i.order_id = ${orderId}::uuid ORDER BY i.product_id`),
      this.db.$queryRaw<PaymentRow[]>(Prisma.sql`
        SELECT ${PAYMENT_COLUMNS} FROM payments p WHERE p.order_id = ${orderId}::uuid`),
      this.db.shipment.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } }),
      this.db.digitalEntitlement.findMany({
        where: { orderItem: { orderId } },
        orderBy: { grantedAt: 'asc' },
      }),
    ]);

    const payment = payments[0];
    return {
      order: toOrderHeader(orderRow),
      items: items.map(toItemSnapshot),
      payment: payment ? toPaymentSnapshot(payment) : null,
      shipments: shipments.map((s) => ({
        id: s.id,
        orderItemId: s.orderItemId,
        status: s.status,
        carrier: s.carrier,
        trackingNumber: s.trackingNumber,
        createdAt: s.createdAt,
      })),
      entitlements: entitlements.map((e) => ({
        id: e.id,
        orderItemId: e.orderItemId,
        status: e.status,
        grantedAt: e.grantedAt,
      })),
    };
  }

  async list(query: OrderListQuery): Promise<Page<OrderSummary>> {
    const conditions: Prisma.Sql[] = [];
    if (query.customerId) conditions.push(Prisma.sql`o.customer_id = ${query.customerId}`);
    if (query.status) conditions.push(Prisma.sql`o.status = ${query.status}::order_status`);
    if (query.createdFrom)
      conditions.push(Prisma.sql`o.created_at >= ${query.createdFrom}::timestamptz`);
    if (query.createdTo)
      conditions.push(Prisma.sql`o.created_at < ${query.createdTo}::timestamptz`);
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor);
      conditions.push(
        Prisma.sql`(o.created_at, o.id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }
    const where =
      conditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.empty;

    const rows = await this.db.$queryRaw<SummaryRow[]>(Prisma.sql`
      SELECT o.id, o.customer_id, o.status::text AS status, o.currency::text AS currency,
             o.total_minor, o.created_at, o.updated_at,
             (SELECT count(*) FROM order_items i WHERE i.order_id = o.id) AS item_count
      FROM orders o
      ${where}
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT ${query.limit + 1}`);

    const pageRows = rows.slice(0, query.limit);
    const last = pageRows[pageRows.length - 1];
    return {
      items: pageRows.map((row) => ({
        id: row.id,
        customerId: row.customer_id,
        status: row.status as OrderStatus,
        total: Money.of(row.total_minor, row.currency),
        itemCount: Number(row.item_count),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({ createdAt: last.created_at, id: last.id })
          : null,
    };
  }
}

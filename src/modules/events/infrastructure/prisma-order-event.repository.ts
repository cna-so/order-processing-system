import { Prisma } from '@prisma/client';
import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type { OrderEventRepository } from '../application/ports/order-event.repository';
import type { NewOrderEvent, OrderEventRecord } from '../domain/order-event';

export class PrismaOrderEventRepository implements OrderEventRepository {
  constructor(private readonly db: PrismaTx) {}

  async append(event: NewOrderEvent): Promise<void> {
    await this.db.orderEvent.create({
      data: {
        orderId: event.orderId,
        orderItemId: event.orderItemId ?? null,
        type: event.type,
        data: event.data ? (event.data as Prisma.InputJsonValue) : Prisma.DbNull,
        correlationId: event.correlationId ?? null,
        actor: event.actor ?? null,
      },
    });
  }

  async list(input: {
    orderId: string;
    afterId?: bigint;
    limit: number;
  }): Promise<OrderEventRecord[]> {
    const rows = await this.db.orderEvent.findMany({
      where: {
        orderId: input.orderId,
        ...(input.afterId !== undefined ? { id: { gt: input.afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: input.limit,
    });
    return rows.map((row) => ({
      id: row.id,
      orderId: row.orderId,
      orderItemId: row.orderItemId,
      type: row.type,
      data: row.data,
      correlationId: row.correlationId,
      actor: row.actor,
      createdAt: row.createdAt,
    }));
  }
}

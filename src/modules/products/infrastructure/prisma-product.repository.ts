import { Prisma } from '@prisma/client';
import type { Product as ProductModel } from '@prisma/client';
import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import { decodeCursor, encodeCursor } from '../../../shared/application/pagination';
import type { Page } from '../../../shared/application/pagination';
import { Money } from '../../../shared/domain/money';
import type {
  ProductListQuery,
  ProductRepository,
} from '../application/ports/product.repository';
import type { NewProduct, Product } from '../domain/product';
import { DuplicateSkuError } from '../domain/product.errors';

function toProduct(row: ProductModel): Product {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    type: row.type,
    price: Money.of(row.priceMinor, row.currency),
    subscriptionDays: row.subscriptionDays,
    digitalMetadata: (row.digitalMetadata as Record<string, unknown> | null) ?? null,
    active: row.active,
    createdAt: row.createdAt,
  };
}

export class PrismaProductRepository implements ProductRepository {
  constructor(private readonly db: PrismaTx) {}

  async create(input: NewProduct): Promise<Product> {
    try {
      const row = await this.db.product.create({
        data: {
          sku: input.sku,
          name: input.name,
          type: input.type,
          priceMinor: input.price.amountMinor,
          currency: input.price.currency,
          subscriptionDays: input.subscriptionDays,
          digitalMetadata: input.digitalMetadata
            ? (input.digitalMetadata as Prisma.InputJsonValue)
            : Prisma.DbNull,
          ...(input.type === 'PHYSICAL'
            ? { inventory: { create: { onHand: input.initialStock ?? 0 } } }
            : {}),
        },
      });
      return toProduct(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new DuplicateSkuError(input.sku);
      }
      throw error;
    }
  }

  async findById(id: string): Promise<Product | null> {
    const row = await this.db.product.findUnique({ where: { id } });
    return row ? toProduct(row) : null;
  }

  async findByIds(ids: readonly string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.product.findMany({ where: { id: { in: [...ids] } } });
    return rows.map(toProduct);
  }

  async list(query: ProductListQuery): Promise<Page<Product>> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const rows = await this.db.product.findMany({
      where: {
        ...(query.type ? { type: query.type } : {}),
        ...(query.activeOnly ? { active: true } : {}),
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const pageRows = rows.slice(0, query.limit);
    const last = pageRows[pageRows.length - 1];
    return {
      items: pageRows.map(toProduct),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({ createdAt: last.createdAt, id: last.id })
          : null,
    };
  }
}

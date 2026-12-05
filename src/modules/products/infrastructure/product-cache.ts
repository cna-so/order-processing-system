import { Inject, Injectable } from '@nestjs/common';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { Money } from '../../../shared/domain/money';
import {
  PRODUCT_REPOSITORY,
  type ProductRepository,
} from '../application/ports/product.repository';
import type { Product } from '../domain/product';

const TTL_SECONDS = 30;
const cacheKey = (id: string): string => `product:v1:${id}`;

interface CachedProduct {
  id: string;
  sku: string;
  name: string;
  type: Product['type'];
  priceMinor: string;
  currency: string;
  subscriptionDays: number | null;
  digitalMetadata: Record<string, unknown> | null;
  active: boolean;
  createdAt: string;
}

export function serializeProduct(product: Product): string {
  const cached: CachedProduct = {
    id: product.id,
    sku: product.sku,
    name: product.name,
    type: product.type,
    priceMinor: product.price.amountMinor.toString(),
    currency: product.price.currency,
    subscriptionDays: product.subscriptionDays,
    digitalMetadata: (product.digitalMetadata as Record<string, unknown> | null) ?? null,
    active: product.active,
    createdAt: product.createdAt.toISOString(),
  };
  return JSON.stringify(cached);
}

/** Returns null for anything that does not look like a valid cache entry. */
export function deserializeProduct(raw: string): Product | null {
  try {
    const c = JSON.parse(raw) as CachedProduct;
    if (typeof c.id !== 'string' || typeof c.priceMinor !== 'string') return null;
    const createdAt = new Date(c.createdAt);
    if (Number.isNaN(createdAt.getTime())) return null;
    return {
      id: c.id,
      sku: c.sku,
      name: c.name,
      type: c.type,
      price: Money.of(BigInt(c.priceMinor), c.currency),
      subscriptionDays: c.subscriptionDays,
      digitalMetadata: c.digitalMetadata,
      active: c.active,
      createdAt,
    };
  } catch {
    return null;
  }
}

/**
 * Read-through cache over the catalog. PostgreSQL stays authoritative: a miss, a corrupt
 * entry or a Redis outage all fall back to the repository. Entries live 30 seconds.
 */
@Injectable()
export class ProductCache {
  constructor(
    @Inject(RedisService) private readonly redis: Pick<RedisService, 'safe'>,
    @Inject(PRODUCT_REPOSITORY) private readonly products: Pick<ProductRepository, 'findByIds'>,
  ) {}

  async getMany(ids: readonly string[]): Promise<Map<string, Product>> {
    const unique = [...new Set(ids)];
    const result = new Map<string, Product>();
    if (unique.length === 0) return result;

    const keys = unique.map(cacheKey);
    const raws = await this.redis.safe<(string | null)[]>(
      (client) => client.mget(...keys),
      keys.map(() => null),
    );

    const missing: string[] = [];
    unique.forEach((id, index) => {
      const raw = raws[index] ?? null;
      const product = raw ? deserializeProduct(raw) : null;
      if (product) result.set(id, product);
      else missing.push(id);
    });

    if (missing.length > 0) {
      const loaded = await this.products.findByIds(missing);
      await Promise.all(
        loaded.map((product) => {
          result.set(product.id, product);
          return this.redis.safe<unknown>(
            (client) =>
              client.set(cacheKey(product.id), serializeProduct(product), 'EX', TTL_SECONDS),
            null,
          );
        }),
      );
    }
    return result;
  }
}

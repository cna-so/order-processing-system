import { Money } from '../../../src/shared/domain/money';
import {
  deserializeProduct,
  ProductCache,
  serializeProduct,
} from '../../../src/modules/products/infrastructure/product-cache';
import { makeProduct } from '../domain/fixtures';

type Client = { mget: jest.Mock; set: jest.Mock };

function fakeRedis(client: Client, failing = false) {
  return {
    safe: async <T>(operation: (c: Client) => Promise<T>, fallback: T): Promise<T> => {
      if (failing) return fallback;
      try {
        return await operation(client);
      } catch {
        return fallback;
      }
    },
  };
}

function memoryClient(): Client & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    mget: jest.fn(async (...keys: string[]) => keys.map((k) => store.get(k) ?? null)),
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
  };
}

const product = makeProduct({
  id: 'p1',
  price: Money.of(1999n, 'USD'),
  createdAt: new Date('2026-01-02T03:04:05.000Z'),
});

describe('product cache serialization', () => {
  it('round-trips Money and dates', () => {
    const restored = deserializeProduct(serializeProduct(product));
    expect(restored?.price.equals(product.price)).toBe(true);
    expect(restored?.createdAt).toEqual(product.createdAt);
  });

  it('rejects corrupt entries', () => {
    expect(deserializeProduct('not json')).toBeNull();
    expect(deserializeProduct('{"id":"x"}')).toBeNull();
  });
});

describe('ProductCache', () => {
  it('loads misses from the repository, caches them, then serves hits from Redis', async () => {
    const client = memoryClient();
    const repo = { findByIds: jest.fn().mockResolvedValue([product]) };
    const cache = new ProductCache(fakeRedis(client) as never, repo);

    expect((await cache.getMany(['p1'])).get('p1')?.price.amountMinor).toBe(1999n);
    expect(client.set).toHaveBeenCalledWith('product:v1:p1', expect.any(String), 'EX', 30);

    const second = await cache.getMany(['p1']);
    expect(second.get('p1')?.price.equals(product.price)).toBe(true);
    expect(repo.findByIds).toHaveBeenCalledTimes(1);
  });

  it('only asks the repository for ids missing from the cache', async () => {
    const client = memoryClient();
    client.store.set('product:v1:p1', serializeProduct(product));
    const other = makeProduct({ id: 'p2' });
    const repo = { findByIds: jest.fn().mockResolvedValue([other]) };

    const result = await new ProductCache(fakeRedis(client) as never, repo).getMany([
      'p1',
      'p2',
      'p1',
    ]);
    expect([...result.keys()].sort()).toEqual(['p1', 'p2']);
    expect(repo.findByIds).toHaveBeenCalledWith(['p2']);
  });

  it('treats a corrupt entry as a miss', async () => {
    const client = memoryClient();
    client.store.set('product:v1:p1', '{broken');
    const repo = { findByIds: jest.fn().mockResolvedValue([product]) };
    const result = await new ProductCache(fakeRedis(client) as never, repo).getMany(['p1']);
    expect(result.get('p1')?.id).toBe('p1');
    expect(repo.findByIds).toHaveBeenCalledWith(['p1']);
  });

  it('falls back to PostgreSQL when Redis is down', async () => {
    const repo = { findByIds: jest.fn().mockResolvedValue([product]) };
    const cache = new ProductCache(fakeRedis(memoryClient(), true) as never, repo);
    expect((await cache.getMany(['p1'])).get('p1')?.id).toBe('p1');
  });
});

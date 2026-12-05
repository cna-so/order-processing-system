import type Redis from 'ioredis';
import { RedisDistributedLock } from '../../../src/infrastructure/redis/redis-distributed-lock';
import { RedisRateLimiter } from '../../../src/infrastructure/redis/redis-rate-limiter';
import type { RedisService } from '../../../src/infrastructure/redis/redis.service';

type FakeClient = { set?: jest.Mock; eval?: jest.Mock };

function fakeRedis(client: FakeClient): Pick<RedisService, 'safe'> {
  return {
    safe: async (operation, fallback) => {
      try {
        return await operation(client as unknown as Redis);
      } catch {
        return fallback;
      }
    },
  };
}

describe('RedisDistributedLock', () => {
  it('acquires with SET NX PX and releases with the owner token', async () => {
    const client = { set: jest.fn().mockResolvedValue('OK'), eval: jest.fn().mockResolvedValue(1) };
    const result = await new RedisDistributedLock(fakeRedis(client)).tryAcquire('lock:o1', 5000);

    expect(result.status).toBe('ACQUIRED');
    expect(client.set).toHaveBeenCalledWith('lock:o1', expect.any(String), 'PX', 5000, 'NX');
    if (result.status !== 'ACQUIRED') throw new Error('unreachable');
    expect(await result.handle.release()).toBe(true);
    expect(client.eval).toHaveBeenCalledWith(expect.any(String), 1, 'lock:o1', result.handle.token);
  });

  it('reports BUSY when another holder owns the key', async () => {
    const client = { set: jest.fn().mockResolvedValue(null) };
    const result = await new RedisDistributedLock(fakeRedis(client)).tryAcquire('lock:o1', 5000);
    expect(result.status).toBe('BUSY');
  });

  it('reports UNAVAILABLE instead of throwing when Redis fails', async () => {
    const client = { set: jest.fn().mockRejectedValue(new Error('down')) };
    const result = await new RedisDistributedLock(fakeRedis(client)).tryAcquire('lock:o1', 5000);
    expect(result.status).toBe('UNAVAILABLE');
  });
});

describe('RedisRateLimiter', () => {
  it('allows requests up to the limit and rejects the next with a retry hint', async () => {
    const eval_ = jest.fn().mockResolvedValueOnce([5, 60000]).mockResolvedValueOnce([6, 42000]);
    const limiter = new RedisRateLimiter(fakeRedis({ eval: eval_ }));

    expect(await limiter.consume('c1', 5, 60)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: 0,
    });
    expect(await limiter.consume('c1', 5, 60)).toEqual({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 42,
    });
  });

  it('fails open when Redis is unavailable', async () => {
    const limiter = new RedisRateLimiter(
      fakeRedis({ eval: jest.fn().mockRejectedValue(new Error('down')) }),
    );
    expect(await limiter.consume('c1', 5, 60)).toEqual({
      allowed: true,
      remaining: 5,
      retryAfterSeconds: 0,
    });
  });
});

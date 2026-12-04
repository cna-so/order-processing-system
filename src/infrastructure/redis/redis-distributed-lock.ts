import { randomUUID } from 'node:crypto';
import type { DistributedLock, LockAttempt } from '../../shared/application/distributed-lock';
import type { RedisService } from './redis.service';

/** Compare-and-delete: only the holder of the matching token may release. */
const RELEASE_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0`;

/**
 * Short-lived coordination lock (SET NX PX + unique token). It only reduces contention:
 * a lock can expire while its holder is paused, so correctness always rests on the
 * PostgreSQL fencing token (order_items.fencing_token), never on this lock.
 */
export class RedisDistributedLock implements DistributedLock {
  constructor(private readonly redis: Pick<RedisService, 'safe'>) {}

  tryAcquire(key: string, ttlMs: number): Promise<LockAttempt> {
    const token = randomUUID();
    return this.redis.safe<LockAttempt>(
      async (client) => {
        const result = await client.set(key, token, 'PX', ttlMs, 'NX');
        if (result !== 'OK') return { status: 'BUSY' };
        return {
          status: 'ACQUIRED',
          handle: { key, token, release: () => this.release(key, token) },
        };
      },
      { status: 'UNAVAILABLE' },
    );
  }

  private release(key: string, token: string): Promise<boolean> {
    return this.redis.safe(
      async (client) => (await client.eval(RELEASE_SCRIPT, 1, key, token)) === 1,
      false,
    );
  }
}

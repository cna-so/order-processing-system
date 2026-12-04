import type { RateLimitDecision, RateLimiter } from '../../shared/application/rate-limiter';
import type { RedisService } from './redis.service';

/** Fixed window: INCR, and set the expiry on the first hit, atomically. */
const WINDOW_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return {count, ttl}`;

export class RedisRateLimiter implements RateLimiter {
  constructor(private readonly redis: Pick<RedisService, 'safe'>) {}

  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitDecision> {
    return this.redis.safe<RateLimitDecision>(
      async (client) => {
        const [count, ttlMs] = (await client.eval(
          WINDOW_SCRIPT,
          1,
          `rl:${key}`,
          String(windowSeconds * 1000),
        )) as [number, number];
        const allowed = count <= limit;
        return {
          allowed,
          remaining: Math.max(0, limit - count),
          retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil(ttlMs / 1000)),
        };
      },
      // Fail open: Redis is an optimisation, never a gate on correctness.
      { allowed: true, remaining: limit, retryAfterSeconds: 0 },
    );
  }
}

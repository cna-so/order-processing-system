import { Global, Module } from '@nestjs/common';
import { DISTRIBUTED_LOCK } from '../../shared/application/distributed-lock';
import { RATE_LIMITER } from '../../shared/application/rate-limiter';
import { RedisDistributedLock } from './redis-distributed-lock';
import { RedisRateLimiter } from './redis-rate-limiter';
import { RedisService } from './redis.service';

@Global()
@Module({
  providers: [
    RedisService,
    {
      provide: DISTRIBUTED_LOCK,
      inject: [RedisService],
      useFactory: (redis: RedisService) => new RedisDistributedLock(redis),
    },
    {
      provide: RATE_LIMITER,
      inject: [RedisService],
      useFactory: (redis: RedisService) => new RedisRateLimiter(redis),
    },
  ],
  exports: [RedisService, DISTRIBUTED_LOCK, RATE_LIMITER],
})
export class RedisModule {}

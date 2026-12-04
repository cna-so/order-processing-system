import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { MetricsService } from '../logging/metrics.service';

/**
 * Redis is an optimisation layer only. Every caller must tolerate failure
 * and fall back to PostgreSQL. `safe()` enforces that pattern.
 */
@Injectable()
export class RedisService implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly metrics: MetricsService,
  ) {
    this.client = new Redis(config.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 2000,
      retryStrategy: (times) => Math.min(times * 200, 5000),
    });
    this.client.on('error', (error: Error) => {
      this.logger.warn(`Redis error: ${error.message}`);
    });
  }

  async safe<T>(operation: (client: Redis) => Promise<T>, fallback: T): Promise<T> {
    try {
      return await operation(this.client);
    } catch (error) {
      this.metrics.redisErrors.inc();
      this.logger.warn(`Redis operation failed, using fallback: ${String(error)}`);
      return fallback;
    }
  }

  async isHealthy(): Promise<boolean> {
    try {
      return this.client.status === 'ready' && (await this.client.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }
}

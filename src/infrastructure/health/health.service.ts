import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { RabbitMqService } from '../rabbitmq/rabbitmq.service';
import { RedisService } from '../redis/redis.service';

export type CheckStatus = 'up' | 'down';

export interface ReadinessReport {
  status: 'ok' | 'degraded' | 'down';
  checks: {
    postgres: CheckStatus;
    redis: CheckStatus;
    rabbitmq?: CheckStatus;
  };
}

const CHECK_TIMEOUT_MS = 2000;

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly rabbit?: RabbitMqService,
  ) {}

  /**
   * PostgreSQL (and RabbitMQ, when this process uses it) are required.
   * Redis is optional: its loss is reported as "degraded", never "down".
   */
  async readiness(): Promise<ReadinessReport> {
    const rabbit = this.rabbit;
    const [postgres, redis, rabbitmq] = await Promise.all([
      this.check(() => this.prisma.isHealthy()),
      this.check(() => this.redis.isHealthy()),
      rabbit ? this.check(() => Promise.resolve(rabbit.isHealthy())) : Promise.resolve(undefined),
    ]);

    const requiredDown = postgres === 'down' || rabbitmq === 'down';
    const status = requiredDown ? 'down' : redis === 'down' ? 'degraded' : 'ok';
    return {
      status,
      checks: { postgres, redis, ...(rabbitmq ? { rabbitmq } : {}) },
    };
  }

  private async check(probe: () => Promise<boolean>): Promise<CheckStatus> {
    try {
      const result = await Promise.race([
        probe(),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), CHECK_TIMEOUT_MS)),
      ]);
      return result ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }
}

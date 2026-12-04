import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './infrastructure/database/database.module';
import { PersistenceModule } from './infrastructure/database/persistence.module';
import { HealthModule } from './infrastructure/health/health.module';
import { WorkerHttpServer } from './infrastructure/health/worker-http.server';
import { LoggingModule } from './infrastructure/logging/logging.module';
import { RabbitMqModule } from './infrastructure/rabbitmq/rabbitmq.module';
import { RedisModule } from './infrastructure/redis/redis.module';

@Module({
  imports: [
    ConfigModule,
    LoggingModule,
    DatabaseModule,
    PersistenceModule,
    RedisModule,
    RabbitMqModule,
    HealthModule,
  ],
  providers: [WorkerHttpServer],
})
export class WorkerModule {}

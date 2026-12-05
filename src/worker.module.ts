import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './infrastructure/database/database.module';
import { PersistenceModule } from './infrastructure/database/persistence.module';
import { HealthModule } from './infrastructure/health/health.module';
import { WorkerHttpServer } from './infrastructure/health/worker-http.server';
import { LoggingModule } from './infrastructure/logging/logging.module';
import { RabbitMqModule } from './infrastructure/rabbitmq/rabbitmq.module';
import { RedisModule } from './infrastructure/redis/redis.module';
import { CompensationModule } from './modules/compensation/compensation.module';
import { FulfillmentModule } from './modules/fulfillment/fulfillment.module';
import { MessagingModule } from './modules/messaging/messaging.module';
import { PaymentsModule } from './modules/payments/payments.module';

@Module({
  imports: [
    ConfigModule,
    LoggingModule,
    DatabaseModule,
    PersistenceModule,
    RedisModule,
    RabbitMqModule,
    HealthModule,
    MessagingModule,
    PaymentsModule,
    FulfillmentModule,
    CompensationModule,
  ],
  providers: [WorkerHttpServer],
})
export class WorkerModule {}

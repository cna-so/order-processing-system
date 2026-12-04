import { Injectable } from '@nestjs/common';
import { Counter, Gauge, Registry, collectDefaultMetrics } from 'prom-client';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  readonly messagesProcessed = new Counter({
    name: 'messages_processed_total',
    help: 'Messages handled by consumers',
    labelNames: ['queue', 'outcome'] as const,
    registers: [this.registry],
  });

  readonly outboxPublished = new Counter({
    name: 'outbox_published_total',
    help: 'Outbox publish attempts',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  });

  readonly outboxPending = new Gauge({
    name: 'outbox_pending',
    help: 'Unpublished outbox rows',
    registers: [this.registry],
  });

  readonly ordersCreated = new Counter({
    name: 'orders_created_total',
    help: 'Order creation requests',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });

  readonly paymentOutcomes = new Counter({
    name: 'payment_outcomes_total',
    help: 'Payment attempts by outcome',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  });

  readonly itemsProcessed = new Counter({
    name: 'items_processed_total',
    help: 'Item fulfillment attempts',
    labelNames: ['type', 'outcome'] as const,
    registers: [this.registry],
  });

  readonly redisErrors = new Counter({
    name: 'redis_errors_total',
    help: 'Redis operations that failed and fell back to PostgreSQL',
    registers: [this.registry],
  });

  readonly rabbitReconnects = new Counter({
    name: 'rabbitmq_reconnects_total',
    help: 'RabbitMQ reconnection attempts',
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }
}

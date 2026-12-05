import { Injectable, type OnModuleInit } from '@nestjs/common';
import { MetricsService } from '../../../infrastructure/logging/metrics.service';
import { RabbitMqService } from '../../../infrastructure/rabbitmq/rabbitmq.service';
import { QUEUES } from '../../../infrastructure/rabbitmq/topology';
import { NonRetryableError } from '../../../shared/errors/non-retryable.error';
import { requireString } from '../../messaging/application/payload-guards';
import type { MessageEnvelope } from '../../messaging/contracts/message-envelope';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';
import { ItemFulfillmentService } from '../application/item-fulfillment.service';
import { StartFulfillmentUseCase } from '../application/start-fulfillment.use-case';

/** One queue carries both `payment.succeeded` and `item.process_requested`. */
@Injectable()
export class FulfillmentConsumers implements OnModuleInit {
  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly starter: StartFulfillmentUseCase,
    private readonly items: ItemFulfillmentService,
    private readonly metrics: MetricsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.rabbit.registerConsumer({
      queue: QUEUES.FULFILLMENT_PROCESS,
      handler: (envelope) => this.handle(envelope),
    });
  }

  async handle(envelope: MessageEnvelope): Promise<void> {
    switch (envelope.type) {
      case MESSAGE_TYPES.PAYMENT_SUCCEEDED:
        await this.starter.execute({
          orderId: requireString(envelope.payload, 'orderId'),
          messageId: envelope.messageId,
          correlationId: envelope.correlationId,
        });
        return;
      case MESSAGE_TYPES.ITEM_PROCESS_REQUESTED: {
        const outcome = await this.items.process({
          orderId: requireString(envelope.payload, 'orderId'),
          itemId: requireString(envelope.payload, 'itemId'),
          correlationId: envelope.correlationId,
        });
        this.metrics.itemsProcessed.inc({
          type: outcome.productType ?? 'UNKNOWN',
          outcome: outcome.result,
        });
        return;
      }
      default:
        throw new NonRetryableError(
          `Unexpected message type on fulfillment queue: ${envelope.type}`,
        );
    }
  }
}

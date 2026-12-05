import { Injectable, type OnModuleInit } from '@nestjs/common';
import { MetricsService } from '../../../infrastructure/logging/metrics.service';
import {
  RabbitMqService,
  type DeliveryContext,
} from '../../../infrastructure/rabbitmq/rabbitmq.service';
import { QUEUES } from '../../../infrastructure/rabbitmq/topology';
import { requireString } from '../../messaging/application/payload-guards';
import type { MessageEnvelope } from '../../messaging/contracts/message-envelope';
import { PaymentProcessor } from '../application/payment-processor';

@Injectable()
export class PaymentConsumers implements OnModuleInit {
  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly processor: PaymentProcessor,
    private readonly metrics: MetricsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.rabbit.registerConsumer({
      queue: QUEUES.PAYMENT_PROCESS,
      handler: (envelope) => this.onOrderCreated(envelope),
    });
    await this.rabbit.registerConsumer({
      queue: QUEUES.PAYMENT_RECONCILE,
      handler: (envelope, context) => this.onPaymentUnknown(envelope, context),
    });
  }

  async onOrderCreated(envelope: MessageEnvelope): Promise<void> {
    const orderId = requireString(envelope.payload, 'orderId');
    const result = await this.processor.process({
      orderId,
      messageId: envelope.messageId,
      correlationId: envelope.correlationId,
    });
    this.metrics.paymentOutcomes.inc({ outcome: result });
  }

  async onPaymentUnknown(envelope: MessageEnvelope, context: DeliveryContext): Promise<void> {
    const orderId = requireString(envelope.payload, 'orderId');
    const result = await this.processor.reconcile({
      orderId,
      messageId: envelope.messageId,
      correlationId: envelope.correlationId,
      attempt: context.attempt,
    });
    this.metrics.paymentOutcomes.inc({ outcome: `RECONCILED_${result}` });
  }
}

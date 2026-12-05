import { Injectable, type OnModuleInit } from '@nestjs/common';
import { RabbitMqService } from '../../../infrastructure/rabbitmq/rabbitmq.service';
import { QUEUES } from '../../../infrastructure/rabbitmq/topology';
import { requireString } from '../../messaging/application/payload-guards';
import type { MessageEnvelope } from '../../messaging/contracts/message-envelope';
import { CompensationService } from '../application/compensation.service';

@Injectable()
export class CompensationConsumer implements OnModuleInit {
  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly compensation: CompensationService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.rabbit.registerConsumer({
      queue: QUEUES.COMPENSATION_PROCESS,
      handler: (envelope) => this.handle(envelope),
    });
  }

  async handle(envelope: MessageEnvelope): Promise<void> {
    await this.compensation.execute({
      orderId: requireString(envelope.payload, 'orderId'),
      messageId: envelope.messageId,
      correlationId: envelope.correlationId,
    });
  }
}

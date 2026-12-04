import { Injectable } from '@nestjs/common';
import type { MessageEnvelope } from '../../modules/messaging/contracts/message-envelope';
import type { MessagePublisher } from '../../modules/messaging/application/ports/message-publisher';
import { RabbitMqService } from './rabbitmq.service';
import { EXCHANGES } from './topology';

/** Publishes envelopes to the events exchange; the routing key is the message type. */
@Injectable()
export class RabbitMqMessagePublisher implements MessagePublisher {
  constructor(private readonly rabbit: RabbitMqService) {}

  isAvailable(): boolean {
    return this.rabbit.isHealthy();
  }

  publish(envelope: MessageEnvelope): Promise<void> {
    return this.rabbit.publish({
      exchange: EXCHANGES.events,
      routingKey: envelope.type,
      envelope,
    });
  }
}

import { Module } from '@nestjs/common';
import { RabbitMqMessagePublisher } from '../../infrastructure/rabbitmq/rabbitmq-message-publisher';
import { MESSAGE_PUBLISHER } from './application/ports/message-publisher';
import { OutboxRelay } from './infrastructure/outbox-relay';

/** Worker-side messaging: the relay that turns committed outbox rows into broker messages. */
@Module({
  providers: [
    RabbitMqMessagePublisher,
    { provide: MESSAGE_PUBLISHER, useExisting: RabbitMqMessagePublisher },
    OutboxRelay,
  ],
})
export class MessagingModule {}

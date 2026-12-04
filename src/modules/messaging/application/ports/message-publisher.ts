import type { MessageEnvelope } from '../../contracts/message-envelope';

export const MESSAGE_PUBLISHER = Symbol('MESSAGE_PUBLISHER');

export interface MessagePublisher {
  /** Resolves only after the broker confirmed the message (publisher confirms). */
  publish(envelope: MessageEnvelope): Promise<void>;
}

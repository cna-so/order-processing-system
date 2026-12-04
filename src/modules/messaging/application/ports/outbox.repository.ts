import type { MessageType, NewOutboxMessage } from '../../contracts/message-types';

export interface OutboxRecord {
  id: string;
  aggregateId: string;
  type: MessageType;
  payload: unknown;
  correlationId: string;
  attempts: number;
  createdAt: Date;
}

export interface OutboxRepository {
  /** Must run inside the same transaction as the state change it announces. Returns the message id. */
  enqueue<T extends MessageType>(message: NewOutboxMessage<T>): Promise<string>;
  /**
   * Short-lease claim: UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING.
   * Concurrent relays never receive the same row; an expired lease makes a row claimable again.
   */
  claimBatch(input: { limit: number; leaseMs: number }): Promise<OutboxRecord[]>;
  markPublished(id: string): Promise<void>;
  markFailed(input: { id: string; error: string; retryDelayMs: number }): Promise<void>;
  countPending(): Promise<number>;
}

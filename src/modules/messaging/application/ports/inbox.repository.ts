export interface InboxRepository {
  /**
   * INSERT ... ON CONFLICT DO NOTHING on PK(consumer, message_id).
   * Returns true only the first time. Call it inside the transaction that applies the
   * message's side effects, so a rollback also forgets the message.
   */
  tryRecord(consumer: string, messageId: string): Promise<boolean>;
}

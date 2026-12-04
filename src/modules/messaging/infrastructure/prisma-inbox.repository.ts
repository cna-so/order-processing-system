import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type { InboxRepository } from '../application/ports/inbox.repository';

export class PrismaInboxRepository implements InboxRepository {
  constructor(private readonly db: PrismaTx) {}

  async tryRecord(consumer: string, messageId: string): Promise<boolean> {
    const inserted = await this.db.$executeRaw`
      INSERT INTO processed_messages (consumer, message_id)
      VALUES (${consumer}, ${messageId}::uuid)
      ON CONFLICT DO NOTHING`;
    return inserted === 1;
  }
}

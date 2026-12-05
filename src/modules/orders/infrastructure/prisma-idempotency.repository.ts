import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type {
  IdempotencyBegin,
  IdempotencyRepository,
} from '../application/ports/idempotency.repository';

export class PrismaIdempotencyRepository implements IdempotencyRepository {
  constructor(private readonly db: PrismaTx) {}

  async begin(input: {
    customerId: string;
    key: string;
    requestHash: string;
  }): Promise<IdempotencyBegin> {
    // A concurrent duplicate blocks here until the first transaction commits or rolls back.
    const inserted = await this.db.$queryRaw<{ id: string }[]>`
      INSERT INTO idempotency_keys (customer_id, key, request_hash)
      VALUES (${input.customerId}, ${input.key}, ${input.requestHash})
      ON CONFLICT (customer_id, key) DO NOTHING
      RETURNING id`;
    const created = inserted[0];
    if (created) return { kind: 'NEW', keyId: created.id };

    const existing = await this.db.$queryRaw<{ request_hash: string; order_id: string | null }[]>`
      SELECT request_hash::text AS request_hash, order_id
      FROM idempotency_keys
      WHERE customer_id = ${input.customerId} AND key = ${input.key}`;
    const row = existing[0];
    if (!row) throw new Error('Idempotency key vanished after conflict');
    return { kind: 'EXISTING', requestHash: row.request_hash, orderId: row.order_id };
  }

  async attachOrder(keyId: string, orderId: string): Promise<void> {
    await this.db.$executeRaw`
      UPDATE idempotency_keys SET order_id = ${orderId}::uuid WHERE id = ${keyId}::uuid`;
  }
}

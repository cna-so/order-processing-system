import { Prisma } from '@prisma/client';
import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type { OutboxRecord, OutboxRepository } from '../application/ports/outbox.repository';
import {
  AGGREGATE_TYPE_ORDER,
  type MessageType,
  type NewOutboxMessage,
} from '../contracts/message-types';

interface OutboxRow {
  id: string;
  aggregate_id: string;
  type: string;
  payload: unknown;
  correlation_id: string;
  attempts: number;
  created_at: Date;
}

export class PrismaOutboxRepository implements OutboxRepository {
  constructor(private readonly db: PrismaTx) {}

  async enqueue<T extends MessageType>(message: NewOutboxMessage<T>): Promise<string> {
    const row = await this.db.outboxEvent.create({
      data: {
        aggregateType: AGGREGATE_TYPE_ORDER,
        aggregateId: message.aggregateId,
        type: message.type,
        payload: message.payload as Prisma.InputJsonValue,
        correlationId: message.correlationId,
        ...(message.availableAt ? { availableAt: message.availableAt } : {}),
      },
      select: { id: true },
    });
    return row.id;
  }

  async claimBatch(input: { limit: number; leaseMs: number }): Promise<OutboxRecord[]> {
    const leaseSeconds = input.leaseMs / 1000;
    const rows = await this.db.$queryRaw<OutboxRow[]>`
      UPDATE outbox_events
      SET locked_until = now() + make_interval(secs => ${leaseSeconds}::double precision),
          attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM outbox_events
        WHERE published_at IS NULL
          AND available_at <= now()
          AND (locked_until IS NULL OR locked_until < now())
        ORDER BY available_at, created_at
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, aggregate_id, type, payload, correlation_id, attempts, created_at`;
    return rows
      .map((row) => ({
        id: row.id,
        aggregateId: row.aggregate_id,
        type: row.type as MessageType,
        payload: row.payload,
        correlationId: row.correlation_id,
        attempts: row.attempts,
        createdAt: row.created_at,
      }))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async markPublished(id: string): Promise<void> {
    await this.db.$executeRaw`
      UPDATE outbox_events
      SET published_at = now(), locked_until = NULL, last_error = NULL
      WHERE id = ${id}::uuid AND published_at IS NULL`;
  }

  async markFailed(input: { id: string; error: string; retryDelayMs: number }): Promise<void> {
    const delaySeconds = input.retryDelayMs / 1000;
    await this.db.$executeRaw`
      UPDATE outbox_events
      SET locked_until = NULL, last_error = ${input.error},
          available_at = now() + make_interval(secs => ${delaySeconds}::double precision)
      WHERE id = ${input.id}::uuid AND published_at IS NULL`;
  }

  async countPending(): Promise<number> {
    const rows = await this.db.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM outbox_events WHERE published_at IS NULL`;
    return Number(rows[0]?.count ?? 0n);
  }
}

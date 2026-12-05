import { Prisma } from '@prisma/client';
import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import { toItemSnapshot, type ItemRow } from '../../../infrastructure/database/rows';
import { ITEM_COLUMNS } from '../../../infrastructure/database/sql-fragments';
import type {
  ClaimRejection,
  ClaimResult,
  ItemLease,
  OrderItemRepository,
  ReclaimedItem,
} from '../application/ports/order-item.repository';

interface ClaimedRow extends ItemRow {
  customer_id: string;
}

export interface ClaimDiagnosis {
  item_status: string;
  order_status: string;
  cancel_requested: boolean;
  retry_pending: boolean | null;
  lease_active: boolean | null;
}

/** Explains why a conditional claim matched nothing. Advisory: the UPDATE was authoritative. */
export function classifyClaimRejection(info: ClaimDiagnosis | undefined): ClaimRejection {
  if (!info) return 'NOT_FOUND';
  switch (info.item_status) {
    case 'COMPLETED':
      return 'ALREADY_COMPLETED';
    case 'CANCELLED':
    case 'COMPENSATED':
      return 'CANCELLED';
    case 'FAILED':
      return 'FAILED';
    case 'PROCESSING':
      if (info.lease_active) return 'LOCKED_BY_OTHER';
      break;
    case 'PENDING':
      if (info.retry_pending) return 'RETRY_NOT_DUE';
      break;
  }
  if (info.cancel_requested || info.order_status === 'CANCELLED') return 'CANCELLED';
  return 'ORDER_NOT_READY';
}

export class PrismaOrderItemRepository implements OrderItemRepository {
  constructor(private readonly db: PrismaTx) {}

  async claim(input: {
    itemId: string;
    workerId: string;
    leaseSeconds: number;
  }): Promise<ClaimResult> {
    const rows = await this.db.$queryRaw<ClaimedRow[]>(Prisma.sql`
      UPDATE order_items AS i
      SET status = 'PROCESSING',
          locked_by = ${input.workerId},
          lease_expires_at = now() + make_interval(secs => ${input.leaseSeconds}::double precision),
          attempts = i.attempts + 1,
          fencing_token = i.fencing_token + 1,
          next_attempt_at = NULL,
          updated_at = now()
      FROM orders AS o
      WHERE i.id = ${input.itemId}::uuid
        AND o.id = i.order_id
        AND o.status = 'FULFILLING'
        AND o.cancel_requested = false
        AND (
          (i.status = 'PENDING' AND (i.next_attempt_at IS NULL OR i.next_attempt_at <= now()))
          OR (i.status = 'PROCESSING' AND i.lease_expires_at < now())
        )
      RETURNING ${ITEM_COLUMNS}, o.currency::text AS currency, o.customer_id`);

    const claimed = rows[0];
    if (claimed) {
      return { kind: 'CLAIMED', item: toItemSnapshot(claimed), customerId: claimed.customer_id };
    }

    const info = await this.db.$queryRaw<ClaimDiagnosis[]>(Prisma.sql`
      SELECT i.status::text AS item_status,
             o.status::text AS order_status,
             o.cancel_requested,
             (i.next_attempt_at > now()) AS retry_pending,
             (i.lease_expires_at > now()) AS lease_active
      FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE i.id = ${input.itemId}::uuid`);
    return { kind: 'NOT_CLAIMABLE', reason: classifyClaimRejection(info[0]) };
  }

  async complete(lease: ItemLease): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      UPDATE order_items
      SET status = 'COMPLETED', locked_by = NULL, lease_expires_at = NULL,
          last_error = NULL, completed_at = now(), updated_at = now()
      WHERE id = ${lease.itemId}::uuid AND status = 'PROCESSING'
        AND locked_by = ${lease.workerId} AND fencing_token = ${lease.fencingToken}::bigint`;
    return affected > 0;
  }

  async release(lease: ItemLease & { error: string; retryAt?: Date }): Promise<boolean> {
    const retryAt = lease.retryAt ?? null;
    const affected = await this.db.$executeRaw`
      UPDATE order_items
      SET status = 'PENDING', locked_by = NULL, lease_expires_at = NULL,
          last_error = ${lease.error}, next_attempt_at = ${retryAt}::timestamptz, updated_at = now()
      WHERE id = ${lease.itemId}::uuid AND status = 'PROCESSING'
        AND locked_by = ${lease.workerId} AND fencing_token = ${lease.fencingToken}::bigint`;
    return affected > 0;
  }

  async fail(lease: ItemLease & { error: string }): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      UPDATE order_items
      SET status = 'FAILED', locked_by = NULL, lease_expires_at = NULL,
          last_error = ${lease.error}, updated_at = now()
      WHERE id = ${lease.itemId}::uuid AND status = 'PROCESSING'
        AND locked_by = ${lease.workerId} AND fencing_token = ${lease.fencingToken}::bigint`;
    return affected > 0;
  }

  async reclaimExpired(limit: number): Promise<ReclaimedItem[]> {
    const rows = await this.db.$queryRaw<{ id: string; order_id: string }[]>(Prisma.sql`
      UPDATE order_items
      SET status = 'PENDING', locked_by = NULL, lease_expires_at = NULL,
          last_error = 'lease expired', updated_at = now()
      WHERE id IN (
        SELECT id FROM order_items
        WHERE status = 'PROCESSING' AND lease_expires_at < now()
        ORDER BY lease_expires_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, order_id`);
    return rows.map((row) => ({ itemId: row.id, orderId: row.order_id }));
  }

  async resetFailedForRetry(input: { orderId: string; itemId?: string }): Promise<string[]> {
    const onlyItem = input.itemId ? Prisma.sql`AND id = ${input.itemId}::uuid` : Prisma.empty;
    const rows = await this.db.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE order_items
      SET status = 'PENDING', next_attempt_at = NULL, last_error = NULL, updated_at = now()
      WHERE order_id = ${input.orderId}::uuid AND status = 'FAILED' ${onlyItem}
      RETURNING id`);
    return rows.map((row) => row.id);
  }

  async cancelUnstarted(orderId: string): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE order_items
      SET status = 'CANCELLED', updated_at = now()
      WHERE order_id = ${orderId}::uuid AND status IN ('PENDING', 'FAILED')
      RETURNING id`);
    return rows.map((row) => row.id);
  }

  async markCompensated(itemId: string): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      UPDATE order_items SET status = 'COMPENSATED', updated_at = now()
      WHERE id = ${itemId}::uuid AND status = 'COMPLETED'`;
    return affected > 0;
  }
}

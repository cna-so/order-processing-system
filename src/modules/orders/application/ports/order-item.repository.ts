import type { OrderItemSnapshot } from '../../domain/order';

export interface ItemLease {
  itemId: string;
  workerId: string;
  /** Monotonic per claim; stale workers cannot complete an item they no longer own. */
  fencingToken: bigint;
}

export type ClaimRejection =
  | 'NOT_FOUND'
  | 'ALREADY_COMPLETED'
  | 'LOCKED_BY_OTHER'
  | 'ORDER_NOT_READY'
  | 'RETRY_NOT_DUE'
  | 'CANCELLED'
  | 'FAILED';

export type ClaimResult =
  | { kind: 'CLAIMED'; item: OrderItemSnapshot; customerId: string }
  | { kind: 'NOT_CLAIMABLE'; reason: ClaimRejection };

export interface ReclaimedItem {
  itemId: string;
  orderId: string;
}

export interface OrderItemRepository {
  /**
   * Conditional UPDATE: claims PENDING items (or PROCESSING items with an expired lease)
   * whose order is PAID/FULFILLING and not cancel-requested. Bumps the fencing token.
   */
  claim(input: { itemId: string; workerId: string; leaseSeconds: number }): Promise<ClaimResult>;
  /** PROCESSING -> COMPLETED, only if the lease (owner + token) still matches. */
  complete(lease: ItemLease): Promise<boolean>;
  /** PROCESSING -> PENDING (transient failure); keeps the attempt count and last error. */
  release(lease: ItemLease & { error: string; retryAt?: Date }): Promise<boolean>;
  /** PROCESSING -> FAILED (terminal until a manual retry). */
  fail(lease: ItemLease & { error: string }): Promise<boolean>;
  /** PROCESSING items whose lease expired -> PENDING. Used by the lease reaper. */
  reclaimExpired(limit: number): Promise<ReclaimedItem[]>;
  /** FAILED -> PENDING for one item or all failed items of an order. Returns the reset ids. */
  resetFailedForRetry(input: { orderId: string; itemId?: string }): Promise<string[]>;
  /** PENDING/FAILED -> CANCELLED. Returns the cancelled ids. */
  cancelUnstarted(orderId: string): Promise<string[]>;
  /** COMPLETED -> COMPENSATED. */
  markCompensated(itemId: string): Promise<boolean>;
}

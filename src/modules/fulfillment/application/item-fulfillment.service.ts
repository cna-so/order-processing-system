import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { CLOCK, type Clock } from '../../../shared/application/clock';
import {
  DISTRIBUTED_LOCK,
  type DistributedLock,
} from '../../../shared/application/distributed-lock';
import type { TransactionContext } from '../../../shared/application/transaction-context';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { NonRetryableError } from '../../../shared/errors/non-retryable.error';
import { ORDER_EVENT_TYPES } from '../../events/domain/order-event';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';
import { refreshOrderStatus } from '../../orders/application/refresh-order-status';
import type {
  ClaimRejection,
  ItemLease,
} from '../../orders/application/ports/order-item.repository';
import type { OrderItemSnapshot } from '../../orders/domain/order';
import type { ProductType } from '../../products/domain/product';
import {
  InvalidItemConfigurationError,
  ItemNotReadyError,
  LeaseLostError,
  PermanentItemError,
} from '../domain/item-processing.errors';
import { ITEM_PROCESSORS, type ItemProcessor } from './ports/item-processor';

export type ItemResult = 'COMPLETED' | 'FAILED' | 'RETRY_SCHEDULED' | 'SKIPPED' | 'LEASE_LOST';
export interface ItemOutcome {
  result: ItemResult;
  productType: ProductType | null;
}

const MAX_RETRY_DELAY_MS = 5 * 60_000;

export function itemRetryDelayMs(attempts: number): number {
  return Math.min(5000 * 2 ** Math.max(0, attempts - 1), MAX_RETRY_DELAY_MS);
}

interface RunContext {
  item: OrderItemSnapshot;
  customerId: string;
  lease: ItemLease;
  correlationId: string;
}

/**
 * Claims one order item and fulfils it. PostgreSQL decides ownership (fenced lease); the
 * Redis lock only avoids pointless contention and is allowed to be missing or expire.
 */
@Injectable()
export class ItemFulfillmentService {
  private readonly processors: ReadonlyMap<ProductType, ItemProcessor>;

  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(DISTRIBUTED_LOCK) private readonly lock: DistributedLock,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ITEM_PROCESSORS) processors: readonly ItemProcessor[],
    @Inject(APP_CONFIG)
    private readonly config: Pick<
      AppConfig,
      'WORKER_ID' | 'LEASE_SECONDS' | 'MAX_DELIVERY_ATTEMPTS'
    >,
  ) {
    this.processors = new Map(processors.map((processor) => [processor.type, processor]));
  }

  async process(input: {
    orderId: string;
    itemId: string;
    correlationId: string;
  }): Promise<ItemOutcome> {
    const attempt = await this.lock.tryAcquire(
      `lock:item:${input.itemId}`,
      this.config.LEASE_SECONDS * 1000,
    );
    if (attempt.status === 'BUSY') {
      throw new ItemNotReadyError(`Item ${input.itemId} is being processed by another worker`);
    }
    try {
      return await this.run(input);
    } finally {
      if (attempt.status === 'ACQUIRED') await attempt.handle.release().catch(() => false);
    }
  }

  private async run(input: { itemId: string; correlationId: string }): Promise<ItemOutcome> {
    const { itemId, correlationId } = input;
    const workerId = this.config.WORKER_ID;

    // Step 1: claim in its own short transaction so the lease is visible to everyone.
    const claim = await this.uow.run(async (tx) => {
      const result = await tx.items.claim({
        itemId,
        workerId,
        leaseSeconds: this.config.LEASE_SECONDS,
      });
      if (result.kind === 'CLAIMED') {
        await tx.events.append({
          orderId: result.item.orderId,
          orderItemId: itemId,
          type: ORDER_EVENT_TYPES.ITEM_PROCESSING_STARTED,
          data: { attempt: result.item.attempts, workerId },
          correlationId,
          actor: workerId,
        });
      }
      return result;
    });
    if (claim.kind === 'NOT_CLAIMABLE') return this.handleRejection(claim.reason, itemId);

    const { item, customerId } = claim;
    const context: RunContext = {
      item,
      customerId,
      correlationId,
      lease: { itemId, workerId, fencingToken: item.fencingToken },
    };

    // Step 2: effects + fenced completion in ONE transaction.
    try {
      await this.uow.run((tx) => this.execute(tx, context));
      return { result: 'COMPLETED', productType: item.productType };
    } catch (error) {
      if (error instanceof LeaseLostError)
        return { result: 'LEASE_LOST', productType: item.productType };
      // Step 3: the effects rolled back; record the failure in a fresh transaction.
      return this.recordFailure(context, error);
    }
  }

  private async execute(tx: TransactionContext, context: RunContext): Promise<void> {
    const { item, customerId, lease, correlationId } = context;
    // Lock order everywhere: order row first, then item rows.
    const order = await tx.orders.lockHeader(item.orderId);
    if (!order) throw new NonRetryableError(`Order ${item.orderId} not found`);

    const processor = this.processors.get(item.productType);
    if (!processor) throw new InvalidItemConfigurationError(`No processor for ${item.productType}`);

    const events = await processor.process(tx, { item, customerId, now: this.clock.now() });
    for (const event of events) {
      await tx.events.append({
        orderId: item.orderId,
        orderItemId: item.id,
        type: event.type,
        data: event.data,
        correlationId,
        actor: lease.workerId,
      });
    }

    // A stale worker fails here and its effects roll back with the transaction.
    if (!(await tx.items.complete(lease))) throw new LeaseLostError(item.id);
    await tx.events.append({
      orderId: item.orderId,
      orderItemId: item.id,
      type: ORDER_EVENT_TYPES.ITEM_COMPLETED,
      data: { attempts: item.attempts },
      correlationId,
      actor: lease.workerId,
    });
    await refreshOrderStatus(tx, item.orderId, correlationId);
  }

  private recordFailure(context: RunContext, error: unknown): Promise<ItemOutcome> {
    const { item, lease, correlationId } = context;
    const message = error instanceof Error ? error.message : String(error);
    const permanent = error instanceof PermanentItemError || error instanceof NonRetryableError;
    const exhausted = item.attempts >= this.config.MAX_DELIVERY_ATTEMPTS;
    const outcome = (result: ItemResult): ItemOutcome => ({
      result,
      productType: item.productType,
    });

    return this.uow.run(async (tx) => {
      await tx.orders.lockHeader(item.orderId);

      if (permanent || exhausted) {
        if (!(await tx.items.fail({ ...lease, error: message }))) return outcome('LEASE_LOST');
        await tx.events.append({
          orderId: item.orderId,
          orderItemId: item.id,
          type: ORDER_EVENT_TYPES.ITEM_FAILED,
          data: { reason: message, permanent, attempts: item.attempts },
          correlationId,
          actor: lease.workerId,
        });
        await refreshOrderStatus(tx, item.orderId, correlationId);
        return outcome('FAILED');
      }

      const retryAt = new Date(this.clock.now().getTime() + itemRetryDelayMs(item.attempts));
      if (!(await tx.items.release({ ...lease, error: message, retryAt })))
        return outcome('LEASE_LOST');
      await tx.events.append({
        orderId: item.orderId,
        orderItemId: item.id,
        type: ORDER_EVENT_TYPES.RETRY_SCHEDULED,
        data: { reason: message, attempt: item.attempts, retryAt: retryAt.toISOString() },
        correlationId,
        actor: lease.workerId,
      });
      await tx.outbox.enqueue({
        aggregateId: item.orderId,
        type: MESSAGE_TYPES.ITEM_PROCESS_REQUESTED,
        payload: { orderId: item.orderId, itemId: item.id },
        correlationId,
        availableAt: retryAt,
      });
      return outcome('RETRY_SCHEDULED');
    });
  }

  private handleRejection(reason: ClaimRejection, itemId: string): ItemOutcome {
    switch (reason) {
      case 'ALREADY_COMPLETED':
      case 'CANCELLED':
      case 'FAILED':
        return { result: 'SKIPPED', productType: null };
      case 'NOT_FOUND':
        throw new NonRetryableError(`Item ${itemId} not found`);
      case 'LOCKED_BY_OTHER':
      case 'RETRY_NOT_DUE':
      case 'ORDER_NOT_READY':
        // Retried with backoff by the consumer; the lease reaper is the safety net.
        throw new ItemNotReadyError(`Item ${itemId} is not claimable yet (${reason})`);
    }
  }
}

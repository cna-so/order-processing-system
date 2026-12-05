import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared/application/clock';
import type { TransactionContext } from '../../../shared/application/transaction-context';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { NonRetryableError } from '../../../shared/errors/non-retryable.error';
import { ORDER_EVENT_TYPES } from '../../events/domain/order-event';
import type { OrderItemSnapshot } from '../../orders/domain/order';
import type { OrderStatus } from '../../orders/domain/order-status';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '../../payments/application/ports/payment-gateway';
import type { PaymentSnapshot } from '../../payments/domain/payment';

export type CompensationResult = 'CANCELLED' | 'WAITING' | 'SKIPPED' | 'DUPLICATE';
export const COMPENSATION_CONSUMER = 'compensation.process';

const COMPENSABLE: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'PAID',
  'FULFILLING',
  'PARTIALLY_FULFILLED',
  'FAILED',
]);
const ACTOR = 'compensation';

type Prepared =
  { kind: 'SKIPPED' } | { kind: 'WAITING' } | { kind: 'READY'; payment: PaymentSnapshot | null };

@Injectable()
export class CompensationService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(input: {
    orderId: string;
    messageId: string;
    correlationId: string;
  }): Promise<CompensationResult> {
    const prepared = await this.uow.run((tx) => this.compensateItems(tx, input));
    if (prepared.kind !== 'READY') return prepared.kind;
    const refund = prepared.payment
      ? await this.gateway.refund({
          providerReference: prepared.payment.providerReference,
          amount: prepared.payment.amount,
        })
      : null;
    return this.uow.run((tx) =>
      this.finish(tx, input, prepared.payment, refund?.refundReference ?? null),
    );
  }

  private async compensateItems(
    tx: TransactionContext,
    input: { orderId: string; correlationId: string },
  ): Promise<Prepared> {
    const order = await tx.orders.lockHeader(input.orderId);
    if (!order) throw new NonRetryableError(`Order ${input.orderId} not found`);
    if (!order.cancelRequested || !COMPENSABLE.has(order.status)) return { kind: 'SKIPPED' };
    await tx.items.cancelUnstarted(order.id);
    const items = await tx.orders.findItems(order.id);
    if (items.some((item) => item.status === 'PROCESSING')) return { kind: 'WAITING' };

    const base = { orderId: order.id, correlationId: input.correlationId, actor: ACTOR };
    const completed = items.filter((item) => item.status === 'COMPLETED');
    if (completed.length > 0) {
      await tx.events.append({
        ...base,
        type: ORDER_EVENT_TYPES.COMPENSATION_STARTED,
        data: { items: completed.length },
      });
    }
    for (const item of completed) {
      await this.undo(tx, item, base);
      await tx.items.markCompensated(item.id);
      await tx.events.append({
        ...base,
        orderItemId: item.id,
        type: ORDER_EVENT_TYPES.ITEM_COMPENSATED,
        data: { productType: item.productType },
      });
    }
    const payment = await tx.payments.findByOrderId(order.id);
    return { kind: 'READY', payment: payment?.status === 'SUCCEEDED' ? payment : null };
  }

  private async undo(
    tx: TransactionContext,
    item: OrderItemSnapshot,
    base: { orderId: string; correlationId: string; actor: string },
  ): Promise<void> {
    switch (item.productType) {
      case 'PHYSICAL':
        if (await tx.inventory.releaseForItem(item.id)) {
          await tx.events.append({
            ...base,
            orderItemId: item.id,
            type: ORDER_EVENT_TYPES.INVENTORY_RELEASED,
            data: { quantity: item.quantity },
          });
        }
        await tx.shipments.cancelForItem(item.id);
        return;
      case 'DIGITAL':
        await tx.entitlements.revokeForItem(item.id);
        return;
      case 'SUBSCRIPTION':
        await tx.subscriptions.revertExtension(item.id, this.clock.now());
        return;
    }
  }

  private async finish(
    tx: TransactionContext,
    input: { orderId: string; messageId: string; correlationId: string },
    payment: PaymentSnapshot | null,
    refundReference: string | null,
  ): Promise<CompensationResult> {
    if (!(await tx.inbox.tryRecord(COMPENSATION_CONSUMER, input.messageId))) return 'DUPLICATE';
    const order = await tx.orders.lockHeader(input.orderId);
    if (!order || !COMPENSABLE.has(order.status)) return 'SKIPPED';
    const items = await tx.orders.findItems(order.id);
    if (items.some((item) => item.status === 'PROCESSING' || item.status === 'COMPLETED'))
      return 'WAITING';

    const base = { orderId: order.id, correlationId: input.correlationId, actor: ACTOR };
    if (payment) {
      const locked = await tx.payments.lockByOrderId(order.id);
      if (locked?.status === 'SUCCEEDED') {
        const refunded = await tx.payments.transition({
          paymentId: locked.id,
          from: ['SUCCEEDED'],
          to: 'REFUNDED',
          refundReference,
        });
        if (!refunded) throw new Error(`Payment ${locked.id} could not be marked REFUNDED`);
        await tx.events.append({
          ...base,
          type: ORDER_EVENT_TYPES.PAYMENT_REFUNDED,
          data: { refundReference },
        });
      }
    }
    const moved = await tx.orders.transition({
      orderId: order.id,
      to: 'CANCELLED',
      from: [order.status],
    });
    if (!moved) throw new Error(`Order ${order.id} could not move ${order.status} -> CANCELLED`);
    await tx.events.append({
      ...base,
      type: ORDER_EVENT_TYPES.ORDER_CANCELLED,
      data: { reason: 'Cancelled after compensation' },
    });
    return 'CANCELLED';
  }
}

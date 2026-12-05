import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { CLOCK, type Clock } from '../../../shared/application/clock';
import type { TransactionContext } from '../../../shared/application/transaction-context';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { NonRetryableError } from '../../../shared/errors/non-retryable.error';
import { ORDER_EVENT_TYPES } from '../../events/domain/order-event';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';
import type { OrderHeader } from '../../orders/domain/order';
import type { OrderStatus } from '../../orders/domain/order-status';
import { buildProviderReference, type PaymentSnapshot } from '../domain/payment';
import type { PaymentStatus } from '../domain/payment-status';
import {
  PAYMENT_GATEWAY,
  type ChargeOutcome,
  type ChargeRequest,
  type LookupOutcome,
  type PaymentGateway,
} from './ports/payment-gateway';

export type PaymentResult = 'PAID' | 'FAILED' | 'CANCELLED' | 'UNKNOWN' | 'SKIPPED' | 'DUPLICATE';

export const PAYMENT_PROCESS_CONSUMER = 'payment.process';
export const PAYMENT_RECONCILE_CONSUMER = 'payment.reconcile';
const RECONCILE_DELAY_MS = 15_000;
/** NOT_FOUND may only be eventual consistency; give the provider this many attempts first. */
const NOT_FOUND_GRACE_ATTEMPTS = 2;
const ACTOR = 'payment-worker';

/** Retryable: the provider has not finished yet, so the message goes back to the retry queue. */
export class PaymentStillPendingError extends Error {
  constructor(message = 'Payment is still pending at the provider') {
    super(message);
    this.name = 'PaymentStillPendingError';
  }
}

interface ChargeStart {
  kind: 'CHARGE';
  order: OrderHeader;
  payment: PaymentSnapshot;
}

interface OutcomeContext {
  order: OrderHeader;
  payment: PaymentSnapshot;
  outcome: ChargeOutcome;
  from: OrderStatus;
  reconciled: boolean;
  correlationId: string;
}

/**
 * Payment workflow. Three short steps keep PostgreSQL authoritative and never hold a
 * transaction open across the provider call:
 *   1. claim:  lock the order, PENDING -> PAYMENT_PROCESSING, create the payment row
 *   2. charge: call the provider (idempotent per providerReference) with a timeout
 *   3. record: lock, compare-and-set payment + order, append events, enqueue outbox messages
 * A timeout or error is UNKNOWN: the charge is never repeated, only looked up (reconcile).
 */
@Injectable()
export class PaymentProcessor {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'PAYMENT_TIMEOUT_MS'>,
  ) {}

  async process(input: {
    orderId: string;
    messageId: string;
    correlationId: string;
  }): Promise<PaymentResult> {
    const start = await this.uow.run((tx) => this.claim(tx, input));
    if (start.kind === 'SKIP') return 'SKIPPED';

    const outcome = await this.charge(start);

    return this.uow.run(async (tx) => {
      if (!(await tx.inbox.tryRecord(PAYMENT_PROCESS_CONSUMER, input.messageId)))
        return 'DUPLICATE';
      const order = await tx.orders.lockHeader(input.orderId);
      const payment = await tx.payments.lockByOrderId(input.orderId);
      if (!order || !payment || order.status !== 'PAYMENT_PROCESSING') return 'SKIPPED';
      return this.applyOutcome(tx, {
        order,
        payment,
        outcome,
        from: 'PAYMENT_PROCESSING',
        reconciled: false,
        correlationId: input.correlationId,
      });
    });
  }

  async reconcile(input: {
    orderId: string;
    messageId: string;
    correlationId: string;
    attempt: number;
  }): Promise<PaymentResult> {
    const current = await this.uow.run((tx) => tx.payments.findByOrderId(input.orderId));
    if (!current || current.status !== 'UNKNOWN') return 'SKIPPED';

    // A lookup error propagates: the consumer retries it with backoff.
    const lookup = await this.gateway.lookup(current.providerReference);
    const outcome = this.toOutcome(lookup, input.attempt);

    return this.uow.run(async (tx) => {
      if (!(await tx.inbox.tryRecord(PAYMENT_RECONCILE_CONSUMER, input.messageId)))
        return 'DUPLICATE';
      const order = await tx.orders.lockHeader(input.orderId);
      const payment = await tx.payments.lockByOrderId(input.orderId);
      if (
        !order ||
        !payment ||
        payment.status !== 'UNKNOWN' ||
        order.status !== 'PAYMENT_UNKNOWN'
      ) {
        return 'SKIPPED';
      }
      return this.applyOutcome(tx, {
        order,
        payment,
        outcome,
        from: 'PAYMENT_UNKNOWN',
        reconciled: true,
        correlationId: input.correlationId,
      });
    });
  }

  private async claim(
    tx: TransactionContext,
    input: { orderId: string; correlationId: string },
  ): Promise<ChargeStart | { kind: 'SKIP' }> {
    const order = await tx.orders.lockHeader(input.orderId);
    if (!order) throw new NonRetryableError(`Order ${input.orderId} not found`);

    if (order.status === 'PENDING') {
      const payment = await tx.payments.createPendingIfAbsent({
        orderId: order.id,
        amount: order.total,
        providerReference: buildProviderReference(order.id, 1),
      });
      const moved = await tx.orders.transition({
        orderId: order.id,
        to: 'PAYMENT_PROCESSING',
        from: ['PENDING'],
      });
      if (!moved) return { kind: 'SKIP' };
      await tx.events.append({
        orderId: order.id,
        type: ORDER_EVENT_TYPES.PAYMENT_STARTED,
        data: { providerReference: payment.providerReference, attempt: payment.attempts },
        correlationId: input.correlationId,
        actor: ACTOR,
      });
      return { kind: 'CHARGE', order, payment };
    }

    // A previous worker crashed after claiming (or this is a retry): charging again with the
    // same providerReference is safe because the provider is idempotent per reference.
    if (order.status === 'PAYMENT_PROCESSING') {
      const payment = await tx.payments.findByOrderId(order.id);
      if (payment?.status === 'PENDING') return { kind: 'CHARGE', order, payment };
    }
    return { kind: 'SKIP' };
  }

  private async charge(start: ChargeStart): Promise<ChargeOutcome> {
    const request: ChargeRequest = {
      providerReference: start.payment.providerReference,
      orderId: start.order.id,
      amount: start.payment.amount,
      customerReference: start.order.paymentReference,
    };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<ChargeOutcome>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'UNKNOWN' }), this.config.PAYMENT_TIMEOUT_MS);
    });
    try {
      const attempt = this.gateway
        .charge(request)
        .catch((): ChargeOutcome => ({ kind: 'UNKNOWN' }));
      return await Promise.race([attempt, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private toOutcome(lookup: LookupOutcome, attempt: number): ChargeOutcome {
    switch (lookup.kind) {
      case 'SUCCEEDED':
        return { kind: 'SUCCEEDED', transactionId: lookup.transactionId };
      case 'DECLINED':
        return { kind: 'DECLINED', reason: lookup.reason };
      case 'PENDING':
        throw new PaymentStillPendingError();
      case 'NOT_FOUND':
        if (attempt < NOT_FOUND_GRACE_ATTEMPTS) {
          throw new PaymentStillPendingError('Provider has no record of the charge yet');
        }
        return { kind: 'DECLINED', reason: 'Provider has no record of the charge' };
    }
  }

  private async applyOutcome(tx: TransactionContext, ctx: OutcomeContext): Promise<PaymentResult> {
    const { order, payment, outcome, from, reconciled, correlationId } = ctx;
    const base = { orderId: order.id, correlationId, actor: ACTOR };
    const resolvable: PaymentStatus[] = ['PENDING', 'UNKNOWN'];

    switch (outcome.kind) {
      case 'SUCCEEDED': {
        const recorded = await tx.payments.transition({
          paymentId: payment.id,
          from: resolvable,
          to: 'SUCCEEDED',
          providerTransactionId: outcome.transactionId,
        });
        if (!recorded) return 'SKIPPED';
        await this.moveOrder(tx, order.id, 'PAID', from);
        if (reconciled) {
          await tx.events.append({
            ...base,
            type: ORDER_EVENT_TYPES.PAYMENT_RECONCILED,
            data: { outcome: 'SUCCEEDED' },
          });
        }
        await tx.events.append({
          ...base,
          type: ORDER_EVENT_TYPES.PAYMENT_SUCCEEDED,
          data: {
            transactionId: outcome.transactionId,
            amount: {
              amountMinor: payment.amount.amountMinor.toString(),
              currency: payment.amount.currency,
            },
          },
        });
        if (order.cancelRequested) {
          await tx.outbox.enqueue({
            aggregateId: order.id,
            type: MESSAGE_TYPES.ORDER_COMPENSATION_REQUESTED,
            payload: {
              orderId: order.id,
              reason: 'Cancellation requested while payment was in flight',
            },
            correlationId,
          });
        } else {
          await tx.outbox.enqueue({
            aggregateId: order.id,
            type: MESSAGE_TYPES.PAYMENT_SUCCEEDED,
            payload: { orderId: order.id },
            correlationId,
          });
        }
        return 'PAID';
      }

      case 'DECLINED': {
        const recorded = await tx.payments.transition({
          paymentId: payment.id,
          from: resolvable,
          to: 'FAILED',
          failureReason: outcome.reason,
        });
        if (!recorded) return 'SKIPPED';
        await this.moveOrder(tx, order.id, 'PAYMENT_FAILED', from, outcome.reason);
        if (reconciled) {
          await tx.events.append({
            ...base,
            type: ORDER_EVENT_TYPES.PAYMENT_RECONCILED,
            data: { outcome: 'DECLINED' },
          });
        }
        await tx.events.append({
          ...base,
          type: ORDER_EVENT_TYPES.PAYMENT_FAILED,
          data: { reason: outcome.reason },
        });
        if (order.cancelRequested) {
          await this.moveOrder(tx, order.id, 'CANCELLED', 'PAYMENT_FAILED');
          await tx.events.append({
            ...base,
            type: ORDER_EVENT_TYPES.ORDER_CANCELLED,
            data: { reason: 'Cancelled after payment failure' },
          });
          return 'CANCELLED';
        }
        return 'FAILED';
      }

      case 'UNKNOWN': {
        if (from !== 'PAYMENT_PROCESSING') return 'SKIPPED';
        const recorded = await tx.payments.transition({
          paymentId: payment.id,
          from: ['PENDING'],
          to: 'UNKNOWN',
        });
        if (!recorded) return 'SKIPPED';
        await this.moveOrder(tx, order.id, 'PAYMENT_UNKNOWN', from);
        await tx.events.append({
          ...base,
          type: ORDER_EVENT_TYPES.PAYMENT_UNKNOWN,
          data: { providerReference: payment.providerReference },
        });
        await tx.outbox.enqueue({
          aggregateId: order.id,
          type: MESSAGE_TYPES.PAYMENT_UNKNOWN,
          payload: { orderId: order.id, paymentId: payment.id },
          correlationId,
          availableAt: new Date(this.clock.now().getTime() + RECONCILE_DELAY_MS),
        });
        return 'UNKNOWN';
      }
    }
  }

  /** Throwing rolls the whole transaction back; the consumer retries the message. */
  private async moveOrder(
    tx: TransactionContext,
    orderId: string,
    to: OrderStatus,
    from: OrderStatus,
    failureReason?: string,
  ): Promise<void> {
    const moved = await tx.orders.transition({
      orderId,
      to,
      from: [from],
      ...(failureReason !== undefined ? { failureReason } : {}),
    });
    if (!moved) throw new Error(`Order ${orderId} could not move ${from} -> ${to}`);
  }
}

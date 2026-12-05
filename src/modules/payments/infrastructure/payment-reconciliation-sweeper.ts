import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared/application/clock';
import {
  DISTRIBUTED_LOCK,
  type DistributedLock,
} from '../../../shared/application/distributed-lock';
import { ID_GENERATOR, type IdGenerator } from '../../../shared/application/id-generator';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';

const STALE_AFTER_MS = 5 * 60_000;
const SWEEP_INTERVAL_MS = 5 * 60_000;
/** Slightly shorter than the interval: one worker per window acts as leader. */
const LEADER_LOCK_TTL_MS = 4.5 * 60_000;
const LEADER_LOCK_KEY = 'lock:payment-reconciliation-sweeper';
const BATCH = 50;

/**
 * Self-healing for payments stuck in UNKNOWN (for example after their reconcile message was
 * dead-lettered): re-announces them. Redis only elects a leader to avoid duplicate work; if
 * Redis is down every worker sweeps, which is harmless because reconciliation is idempotent.
 */
@Injectable()
export class PaymentReconciliationSweeper implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(PaymentReconciliationSweeper.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(DISTRIBUTED_LOCK) private readonly lock: DistributedLock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<number> {
    const attempt = await this.lock.tryAcquire(LEADER_LOCK_KEY, LEADER_LOCK_TTL_MS);
    if (attempt.status === 'BUSY') return 0;
    // The lock is deliberately not released: it marks this window as handled.

    const olderThan = new Date(this.clock.now().getTime() - STALE_AFTER_MS);
    return this.uow.run(async (tx) => {
      const stale = await tx.payments.findUnknownOlderThan({ olderThan, limit: BATCH });
      for (const payment of stale) {
        await tx.outbox.enqueue({
          aggregateId: payment.orderId,
          type: MESSAGE_TYPES.PAYMENT_UNKNOWN,
          payload: { orderId: payment.orderId, paymentId: payment.id },
          correlationId: this.ids.uuid(),
        });
      }
      return stale.length;
    });
  }

  private async tick(): Promise<void> {
    try {
      const count = await this.runOnce();
      if (count > 0)
        this.logger.warn(`Re-announced ${count} stale UNKNOWN payment(s) for reconciliation`);
    } catch (error) {
      this.logger.warn(`Reconciliation sweep failed: ${String(error)}`);
    }
  }
}

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../shared/application/id-generator';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import { ORDER_EVENT_TYPES } from '../../events/domain/order-event';
import { MESSAGE_TYPES } from '../../messaging/contracts/message-types';

const INTERVAL_MS = 15_000;
const BATCH = 50;

@Injectable()
export class LeaseReaper implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(LeaseReaper.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<number> {
    return this.uow.run(async (tx) => {
      const reclaimed = await tx.items.reclaimExpired(BATCH);
      const compensating = new Set<string>();
      for (const { itemId, orderId } of reclaimed) {
        const correlationId = this.ids.uuid();
        await tx.events.append({
          orderId,
          orderItemId: itemId,
          type: ORDER_EVENT_TYPES.LEASE_EXPIRED,
          data: {},
          correlationId,
          actor: 'lease-reaper',
        });
        const order = await tx.orders.findHeader(orderId);
        if (order?.cancelRequested) {
          if (compensating.has(orderId)) continue;
          compensating.add(orderId);
          await tx.outbox.enqueue({
            aggregateId: orderId,
            type: MESSAGE_TYPES.ORDER_COMPENSATION_REQUESTED,
            payload: { orderId, reason: 'Item lease expired on a cancelled order' },
            correlationId,
          });
        } else {
          await tx.outbox.enqueue({
            aggregateId: orderId,
            type: MESSAGE_TYPES.ITEM_PROCESS_REQUESTED,
            payload: { orderId, itemId },
            correlationId,
          });
        }
      }
      return reclaimed.length;
    });
  }

  private async tick(): Promise<void> {
    try {
      const count = await this.runOnce();
      if (count > 0) this.logger.warn(`Reclaimed ${count} item(s) with expired leases`);
    } catch (error) {
      this.logger.warn(`Lease reaper iteration failed: ${String(error)}`);
    }
  }
}

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { MetricsService } from '../../../infrastructure/logging/metrics.service';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../shared/application/unit-of-work';
import type { OutboxRecord } from '../application/ports/outbox.repository';
import { MESSAGE_PUBLISHER, type MessagePublisher } from '../application/ports/message-publisher';
import type { MessageEnvelope } from '../contracts/message-envelope';

/** A claimed row stays invisible to other relays for this long. */
const LEASE_MS = 60_000;
const MAX_BACKOFF_MS = 60_000;
const GAUGE_INTERVAL_MS = 5_000;

export function outboxBackoffMs(attempts: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

export function toEnvelope(record: OutboxRecord): MessageEnvelope {
  return {
    messageId: record.id,
    type: record.type,
    aggregateId: record.aggregateId,
    correlationId: record.correlationId,
    occurredAt: record.createdAt.toISOString(),
    payload: record.payload,
  };
}

export interface RelayRunResult {
  published: number;
  failed: number;
  skipped: boolean;
}

type RelayPublisher = MessagePublisher & { isAvailable?(): boolean };

/**
 * Transactional outbox relay. Rows are claimed with a lease (FOR UPDATE SKIP LOCKED), published
 * with broker confirms and only then marked published. A crash between publish and mark causes a
 * duplicate delivery, never a loss; consumers are idempotent.
 */
@Injectable()
export class OutboxRelay implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxRelay.name);
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private loop: Promise<void> | undefined;
  private lastGaugeAt = 0;

  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(MESSAGE_PUBLISHER) private readonly publisher: RelayPublisher,
    @Inject(APP_CONFIG)
    private readonly config: Pick<AppConfig, 'OUTBOX_POLL_MS' | 'OUTBOX_BATCH_SIZE'>,
    private readonly metrics: MetricsService,
  ) {}

  onModuleInit(): void {
    this.schedule(0);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.loop?.catch(() => undefined);
  }

  async runOnce(): Promise<RelayRunResult> {
    // While the broker is down, leave rows untouched instead of burning their attempts.
    if (this.publisher.isAvailable && !this.publisher.isAvailable()) {
      return { published: 0, failed: 0, skipped: true };
    }

    const records = await this.uow.run((tx) =>
      tx.outbox.claimBatch({ limit: this.config.OUTBOX_BATCH_SIZE, leaseMs: LEASE_MS }),
    );

    let published = 0;
    let failed = 0;
    for (const record of records) {
      try {
        await this.publisher.publish(toEnvelope(record));
      } catch (error) {
        failed += 1;
        this.metrics.outboxPublished.inc({ outcome: 'failed' });
        await this.markFailed(record, error);
        continue;
      }
      published += 1;
      this.metrics.outboxPublished.inc({ outcome: 'published' });
      try {
        await this.uow.run((tx) => tx.outbox.markPublished(record.id));
      } catch (error) {
        // Broker has the message; the expired lease will republish it as a harmless duplicate.
        this.logger.warn(`Could not mark outbox ${record.id} published: ${String(error)}`);
      }
    }
    return { published, failed, skipped: false };
  }

  private async markFailed(record: OutboxRecord, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.warn(
      `Publish failed outbox=${record.id} type=${record.type} attempt=${record.attempts}: ${message}`,
    );
    try {
      await this.uow.run((tx) =>
        tx.outbox.markFailed({
          id: record.id,
          error: message.slice(0, 500),
          retryDelayMs: outboxBackoffMs(record.attempts),
        }),
      );
    } catch (markError) {
      this.logger.warn(`Could not record outbox failure for ${record.id}: ${String(markError)}`);
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.loop = this.tick();
    }, delayMs);
  }

  private async tick(): Promise<void> {
    let nextDelay = this.config.OUTBOX_POLL_MS;
    try {
      const result = await this.runOnce();
      // A full batch means more work is waiting: poll again immediately.
      if (result.published + result.failed >= this.config.OUTBOX_BATCH_SIZE) nextDelay = 0;
      await this.refreshGauge();
    } catch (error) {
      this.logger.warn(`Outbox relay iteration failed (PostgreSQL unavailable?): ${String(error)}`);
      nextDelay = Math.max(nextDelay, 1000);
    }
    this.schedule(nextDelay);
  }

  private async refreshGauge(): Promise<void> {
    const now = Date.now();
    if (now - this.lastGaugeAt < GAUGE_INTERVAL_MS) return;
    this.lastGaugeAt = now;
    this.metrics.outboxPending.set(await this.uow.run((tx) => tx.outbox.countPending()));
  }
}

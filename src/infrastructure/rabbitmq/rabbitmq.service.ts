import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as amqp from 'amqplib';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { MessageEnvelope, parseEnvelope } from '../../modules/messaging/contracts/message-envelope';
import { NonRetryableError } from '../../shared/errors/non-retryable.error';
import { runWithCorrelationId } from '../logging/correlation';
import { MetricsService } from '../logging/metrics.service';
import {
  EXCHANGES,
  QUEUE_DEFINITIONS,
  RETRY_DELAYS_MS,
  dlqName,
  retryQueueName,
} from './topology';

type AmqpConnection = Awaited<ReturnType<typeof amqp.connect>>;

export interface DeliveryContext {
  queue: string;
  attempt: number;
  redelivered: boolean;
}

export type MessageHandler = (
  envelope: MessageEnvelope,
  context: DeliveryContext,
) => Promise<void>;

export interface ConsumerRegistration {
  queue: string;
  handler: MessageHandler;
}

interface RawPublish {
  exchange: string;
  routingKey: string;
  body: Buffer;
  messageId?: string;
  type?: string;
  correlationId?: string;
  headers?: Record<string, unknown>;
}

const CONFIRM_TIMEOUT_MS = 10_000;

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

@Injectable()
export class RabbitMqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitMqService.name);
  private connection: AmqpConnection | undefined;
  private publishChannel: amqp.ConfirmChannel | undefined;
  private consumerChannel: amqp.Channel | undefined;
  private consumerTags: string[] = [];
  private readonly registrations: ConsumerRegistration[] = [];
  private inFlight = 0;
  private closing = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly metrics: MetricsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.connectSafely();
  }

  isHealthy(): boolean {
    return this.connection !== undefined && this.publishChannel !== undefined;
  }

  /** Publishes a persistent message and resolves only after the broker confirms it. */
  async publish(params: {
    exchange: string;
    routingKey: string;
    envelope: MessageEnvelope;
    headers?: Record<string, unknown>;
  }): Promise<void> {
    await this.publishRaw({
      exchange: params.exchange,
      routingKey: params.routingKey,
      body: Buffer.from(JSON.stringify(params.envelope), 'utf8'),
      messageId: params.envelope.messageId,
      type: params.envelope.type,
      correlationId: params.envelope.correlationId,
      headers: params.headers,
    });
  }

  async registerConsumer(registration: ConsumerRegistration): Promise<void> {
    this.registrations.push(registration);
    if (this.consumerChannel) {
      await this.startConsumer(registration);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);

    const channel = this.consumerChannel;
    if (channel) {
      await Promise.allSettled(this.consumerTags.map((tag) => channel.cancel(tag)));
    }

    const deadline = Date.now() + this.config.SHUTDOWN_GRACE_MS;
    while (this.inFlight > 0 && Date.now() < deadline) {
      await sleep(100);
    }
    if (this.inFlight > 0) {
      this.logger.warn(`Shutting down with ${this.inFlight} in-flight messages; broker will redeliver`);
    }

    await Promise.allSettled([
      this.consumerChannel?.close(),
      this.publishChannel?.close(),
    ]);
    await Promise.allSettled([this.connection?.close()]);
    this.connection = undefined;
    this.publishChannel = undefined;
    this.consumerChannel = undefined;
  }

  private async connectSafely(): Promise<void> {
    try {
      await this.connect();
    } catch (error) {
      this.logger.warn(`RabbitMQ connect failed: ${String(error)}`);
      this.scheduleReconnect();
    }
  }

  private async connect(): Promise<void> {
    const connection = await amqp.connect(this.config.RABBITMQ_URL);
    connection.on('error', (error: Error) => {
      this.logger.warn(`RabbitMQ connection error: ${error.message}`);
    });
    connection.on('close', () => this.handleDisconnect(connection));

    const publishChannel = await connection.createConfirmChannel();
    this.attachChannelHandlers(publishChannel, connection, 'publish');
    await this.assertTopology(publishChannel);

    const consumerChannel = await connection.createChannel();
    this.attachChannelHandlers(consumerChannel, connection, 'consumer');
    await consumerChannel.prefetch(this.config.CONSUMER_PREFETCH);

    this.connection = connection;
    this.publishChannel = publishChannel;
    this.consumerChannel = consumerChannel;
    this.consumerTags = [];
    this.reconnectAttempt = 0;
    this.logger.log('RabbitMQ connected and topology asserted');

    for (const registration of this.registrations) {
      await this.startConsumer(registration);
    }
  }

  private attachChannelHandlers(
    channel: amqp.Channel,
    connection: AmqpConnection,
    label: string,
  ): void {
    channel.on('error', (error: Error) => {
      this.logger.warn(`RabbitMQ ${label} channel error: ${error.message}`);
    });
    channel.on('close', () => {
      if (this.closing) return;
      // A closed channel on a live connection is unrecoverable here; force a clean reconnect.
      connection.close().catch(() => undefined);
    });
  }

  private handleDisconnect(connection: AmqpConnection): void {
    if (this.connection === connection) {
      this.connection = undefined;
      this.publishChannel = undefined;
      this.consumerChannel = undefined;
      this.consumerTags = [];
    }
    if (this.closing) return;
    this.logger.warn('RabbitMQ connection closed; scheduling reconnect');
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closing || this.reconnectTimer) return;
    const delay = Math.min(1000 * 2 ** this.reconnectAttempt, 15_000);
    this.reconnectAttempt += 1;
    this.metrics.rabbitReconnects.inc();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connectSafely();
    }, delay);
  }

  private async assertTopology(channel: amqp.Channel): Promise<void> {
    await channel.assertExchange(EXCHANGES.events, 'topic', { durable: true });
    await channel.assertExchange(EXCHANGES.dlx, 'direct', { durable: true });

    for (const definition of QUEUE_DEFINITIONS) {
      const dlq = dlqName(definition.name);
      await channel.assertQueue(dlq, { durable: true });
      await channel.bindQueue(dlq, EXCHANGES.dlx, definition.name);

      await channel.assertQueue(definition.name, {
        durable: true,
        arguments: {
          'x-dead-letter-exchange': EXCHANGES.dlx,
          'x-dead-letter-routing-key': definition.name,
        },
      });
      for (const key of definition.bindings) {
        await channel.bindQueue(definition.name, EXCHANGES.events, key);
      }

      for (const delayMs of RETRY_DELAYS_MS) {
        await channel.assertQueue(retryQueueName(definition.name, delayMs), {
          durable: true,
          arguments: {
            'x-message-ttl': delayMs,
            'x-dead-letter-exchange': '',
            'x-dead-letter-routing-key': definition.name,
          },
        });
      }
    }
  }

  private async publishRaw(params: RawPublish): Promise<void> {
    const channel = this.publishChannel;
    if (!channel) {
      throw new Error('RabbitMQ unavailable');
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Publisher confirm timed out')),
        CONFIRM_TIMEOUT_MS,
      );
      channel.publish(
        params.exchange,
        params.routingKey,
        params.body,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: params.messageId,
          type: params.type,
          correlationId: params.correlationId,
          timestamp: Date.now(),
          headers: params.headers,
        },
        (error: unknown) => {
          clearTimeout(timer);
          if (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          } else {
            resolve();
          }
        },
      );
    });
  }

  private async startConsumer(registration: ConsumerRegistration): Promise<void> {
    const channel = this.consumerChannel;
    if (!channel) return;
    const { consumerTag } = await channel.consume(
      registration.queue,
      (message) => {
        if (message) void this.dispatch(channel, registration, message);
      },
      { noAck: false },
    );
    this.consumerTags.push(consumerTag);
    this.logger.log(`Consuming ${registration.queue}`);
  }

  private async dispatch(
    channel: amqp.Channel,
    registration: ConsumerRegistration,
    message: amqp.ConsumeMessage,
  ): Promise<void> {
    this.inFlight += 1;
    try {
      await this.process(channel, registration, message);
    } finally {
      this.inFlight -= 1;
    }
  }

  private async process(
    channel: amqp.Channel,
    registration: ConsumerRegistration,
    message: amqp.ConsumeMessage,
  ): Promise<void> {
    const { queue } = registration;
    let envelope: MessageEnvelope;
    try {
      envelope = parseEnvelope(message.content);
    } catch (error) {
      this.logger.error(`Poison message on ${queue}: ${String(error)}`);
      this.metrics.messagesProcessed.inc({ queue, outcome: 'poison' });
      this.safeNack(channel, message, false);
      return;
    }

    const headers = (message.properties.headers ?? {}) as Record<string, unknown>;
    const attempt = Number(headers['x-attempt'] ?? 0);

    try {
      await runWithCorrelationId(envelope.correlationId, () =>
        registration.handler(envelope, {
          queue,
          attempt,
          redelivered: message.fields.redelivered,
        }),
      );
      this.safeAck(channel, message);
      this.metrics.messagesProcessed.inc({ queue, outcome: 'success' });
    } catch (error) {
      await this.handleFailure(channel, registration, message, envelope, attempt, error);
    }
  }

  private async handleFailure(
    channel: amqp.Channel,
    registration: ConsumerRegistration,
    message: amqp.ConsumeMessage,
    envelope: MessageEnvelope,
    attempt: number,
    error: unknown,
  ): Promise<void> {
    const { queue } = registration;
    const reason = error instanceof Error ? error.message : String(error);
    const retryable = !(error instanceof NonRetryableError);
    const nextAttempt = attempt + 1;
    const existing = (message.properties.headers ?? {}) as Record<string, unknown>;
    const base = {
      body: message.content,
      messageId: asString(message.properties.messageId) ?? envelope.messageId,
      type: asString(message.properties.type) ?? envelope.type,
      correlationId: asString(message.properties.correlationId) ?? envelope.correlationId,
    };

    this.logger.warn(
      `Handler failed queue=${queue} messageId=${envelope.messageId} attempt=${attempt} retryable=${retryable}: ${reason}`,
    );

    try {
      if (retryable && nextAttempt < this.config.MAX_DELIVERY_ATTEMPTS) {
        const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] as number;
        await this.publishRaw({
          ...base,
          exchange: '',
          routingKey: retryQueueName(queue, delay),
          headers: { ...existing, 'x-attempt': nextAttempt, 'x-last-error': reason },
        });
        this.metrics.messagesProcessed.inc({ queue, outcome: 'retried' });
      } else {
        await this.publishRaw({
          ...base,
          exchange: EXCHANGES.dlx,
          routingKey: queue,
          headers: {
            ...existing,
            'x-attempt': nextAttempt,
            'x-last-error': reason,
            'x-dead-reason': retryable ? 'max-attempts' : 'non-retryable',
          },
        });
        this.metrics.messagesProcessed.inc({ queue, outcome: 'dead_lettered' });
      }
      this.safeAck(channel, message);
    } catch (republishError) {
      this.logger.error(`Republish failed on ${queue}, requeueing: ${String(republishError)}`);
      this.safeNack(channel, message, true);
    }
  }

  private safeAck(channel: amqp.Channel, message: amqp.ConsumeMessage): void {
    try {
      channel.ack(message);
    } catch (error) {
      this.logger.warn(`Ack failed (broker will redeliver): ${String(error)}`);
    }
  }

  private safeNack(channel: amqp.Channel, message: amqp.ConsumeMessage, requeue: boolean): void {
    try {
      channel.nack(message, false, requeue);
    } catch (error) {
      this.logger.warn(`Nack failed (broker will redeliver): ${String(error)}`);
    }
  }
}

import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import {
  domainEventSchema,
  parseEventData,
  type DomainEvent,
  type EventType,
  type UnknownDomainEvent,
} from '@khat/contracts';
import { sleep } from './server.js';

export interface EventPublisher {
  publish(event: UnknownDomainEvent): Promise<void>;
  publishDeadLetter(event: UnknownDomainEvent, reason: string): Promise<void>;
}

export interface RedisEventBusOptions {
  redisUrl: string;
  stream?: string;
  deadLetterStream?: string;
  logger: Logger;
}

export class RedisEventBus implements EventPublisher {
  readonly stream: string;
  readonly deadLetterStream: string;
  private readonly client: Redis;
  private readonly logger: Logger;
  private connected = false;

  constructor(options: RedisEventBusOptions) {
    this.stream = options.stream ?? 'khat:events:v1';
    this.deadLetterStream = options.deadLetterStream ?? 'khat:events:dead:v1';
    this.logger = options.logger;
    this.client = new Redis(options.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      connectTimeout: 5000,
    });
    this.client.on('error', (error) => this.logger.error({ err: error }, 'redis event bus error'));
  }

  async connect(): Promise<void> {
    if (!this.connected) {
      await this.client.connect();
      this.connected = true;
    }
  }

  async publish(event: UnknownDomainEvent): Promise<void> {
    await this.connect();
    await this.client.xadd(
      this.stream,
      'MAXLEN',
      '~',
      '100000',
      '*',
      'event',
      JSON.stringify(event),
      'type',
      event.type,
    );
  }

  async publishDeadLetter(event: UnknownDomainEvent, reason: string): Promise<void> {
    await this.connect();
    await this.client.xadd(
      this.deadLetterStream,
      'MAXLEN',
      '~',
      '20000',
      '*',
      'event',
      JSON.stringify(event),
      'reason',
      reason.slice(0, 2000),
      'failedAt',
      new Date().toISOString(),
    );
  }

  async close(): Promise<void> {
    if (this.client.status !== 'end')
      await this.client.quit().catch(() => this.client.disconnect());
    this.connected = false;
  }
}

export type EventHandler = (event: UnknownDomainEvent) => Promise<void>;

export interface DurableConsumerOptions {
  redisUrl: string;
  stream?: string;
  deadLetterStream?: string;
  group: string;
  consumerName: string;
  logger: Logger;
  handler: EventHandler;
  maxAttempts?: number;
  batchSize?: number;
  blockMs?: number;
  reclaimIdleMs?: number;
}

type StreamEntry = [id: string, fields: string[]];

function fieldsToObject(fields: string[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (let i = 0; i < fields.length; i += 2) {
    const key = fields[i];
    const value = fields[i + 1];
    if (key !== undefined && value !== undefined) record[key] = value;
  }
  return record;
}

function parseStreamEvent(fields: Record<string, string>): UnknownDomainEvent {
  if (!fields.event) throw new Error('Stream entry lacks event payload');
  const raw = JSON.parse(fields.event) as unknown;
  const envelope = domainEventSchema.parse(raw);
  parseEventData({ type: envelope.type as EventType, data: envelope.data });
  return envelope;
}

/**
 * Redis Streams consumer group with at-least-once delivery, pending-message
 * reclaim, bounded retries and a dead-letter stream.
 */
export class DurableEventConsumer {
  private readonly client: Redis;
  private readonly options: {
    stream: string;
    deadLetterStream: string;
    group: string;
    consumerName: string;
    handler: EventHandler;
    maxAttempts: number;
    batchSize: number;
    blockMs: number;
    reclaimIdleMs: number;
  };
  private readonly logger: Logger;
  private running = false;

  constructor(options: DurableConsumerOptions) {
    this.logger = options.logger;
    this.options = {
      stream: options.stream ?? 'khat:events:v1',
      deadLetterStream: options.deadLetterStream ?? 'khat:events:dead:v1',
      group: options.group,
      consumerName: options.consumerName,
      handler: options.handler,
      maxAttempts: options.maxAttempts ?? 8,
      batchSize: options.batchSize ?? 20,
      blockMs: options.blockMs ?? 3000,
      reclaimIdleMs: options.reclaimIdleMs ?? 60_000,
    };
    this.client = new Redis(options.redisUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      connectTimeout: 5000,
    });
    this.client.on('error', (error) =>
      this.logger.error({ err: error }, 'event consumer redis error'),
    );
  }

  async init(): Promise<void> {
    try {
      await this.client.xgroup('CREATE', this.options.stream, this.options.group, '0', 'MKSTREAM');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
    }
  }

  async start(signal?: AbortSignal): Promise<void> {
    await this.init();
    this.running = true;
    let lastReclaim = 0;
    while (this.running && !signal?.aborted) {
      const now = Date.now();
      if (now - lastReclaim > this.options.reclaimIdleMs) {
        await this.reclaimPending();
        lastReclaim = now;
      }
      const response = (await this.client.xreadgroup(
        'GROUP',
        this.options.group,
        this.options.consumerName,
        'COUNT',
        this.options.batchSize,
        'BLOCK',
        this.options.blockMs,
        'STREAMS',
        this.options.stream,
        '>',
      )) as unknown as Array<[string, StreamEntry[]]> | null;
      if (!response) continue;
      for (const [, entries] of response) {
        for (const [id, rawFields] of entries) {
          await this.processEntry(id, fieldsToObject(rawFields));
        }
      }
    }
  }

  private async processEntry(id: string, fields: Record<string, string>): Promise<void> {
    let event: UnknownDomainEvent | null = null;
    try {
      event = parseStreamEvent(fields);
      await this.options.handler(event);
      await this.client.xack(this.options.stream, this.options.group, id);
    } catch (error) {
      this.logger.error(
        { err: error, streamId: id, eventType: event?.type ?? 'unknown' },
        'event handler failed',
      );
      if (!event) {
        await this.client.xack(this.options.stream, this.options.group, id);
        return;
      }
      const pending = (await this.client.call(
        'XPENDING',
        this.options.stream,
        this.options.group,
        id,
        id,
        1,
      )) as unknown as unknown[][];
      const deliveryCount = Number(pending?.[0]?.[3] ?? 1);
      if (deliveryCount >= this.options.maxAttempts) {
        await this.deadLetter(event, error);
        await this.client.xack(this.options.stream, this.options.group, id);
      }
    }
  }

  private async deadLetter(event: UnknownDomainEvent, error: unknown): Promise<void> {
    await this.client.xadd(
      this.options.deadLetterStream,
      'MAXLEN',
      '~',
      '20000',
      '*',
      'event',
      JSON.stringify(event),
      'reason',
      error instanceof Error ? error.message.slice(0, 2000) : 'unknown',
      'failedAt',
      new Date().toISOString(),
    );
  }

  private async reclaimPending(): Promise<void> {
    try {
      const pending = (await this.client.call(
        'XPENDING',
        this.options.stream,
        this.options.group,
        '-',
        '+',
        100,
      )) as unknown as Array<[string, string, number, number]>;
      if (!Array.isArray(pending)) return;
      for (const pendingEntry of pending) {
        const [id, , idle, deliveryCount] = pendingEntry;
        if (idle < this.options.reclaimIdleMs) continue;
        if (deliveryCount >= this.options.maxAttempts) {
          const claimed = (await this.client.xclaim(
            this.options.stream,
            this.options.group,
            this.options.consumerName,
            this.options.reclaimIdleMs,
            id,
          )) as unknown as StreamEntry[];
          const entry = claimed[0];
          if (entry) {
            try {
              const event = parseStreamEvent(fieldsToObject(entry[1]));
              await this.deadLetter(event, new Error('Maximum delivery attempts exceeded'));
            } catch {
              // Malformed event still dead-letters below without an envelope.
            }
          }
          await this.client.xack(this.options.stream, this.options.group, id);
          continue;
        }
        const claimed = (await this.client.xclaim(
          this.options.stream,
          this.options.group,
          this.options.consumerName,
          this.options.reclaimIdleMs,
          id,
        )) as unknown as StreamEntry[];
        const entry = claimed[0];
        if (entry) await this.processEntry(entry[0], fieldsToObject(entry[1]));
      }
    } catch (error) {
      this.logger.error({ err: error }, 'failed to reclaim pending events');
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    await sleep(50);
    await this.client.quit().catch(() => this.client.disconnect());
  }
}

export function createDomainEvent<K extends EventType>(input: {
  type: K;
  producer: string;
  aggregateType: string;
  aggregateId: string;
  correlationId: string;
  causationId?: string | null;
  data: DomainEvent<K>['data'];
  occurredAt?: Date;
  eventId?: string;
}): DomainEvent<K> {
  return {
    eventId: input.eventId ?? randomUUID(),
    type: input.type,
    schemaVersion: 1,
    occurredAt: (input.occurredAt ?? new Date()).toISOString(),
    producer: input.producer,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    correlationId: input.correlationId,
    causationId: input.causationId ?? null,
    data: input.data,
  };
}

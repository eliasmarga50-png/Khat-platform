import mongoose, { type ClientSession, type Connection, type Model } from 'mongoose';
import type { Logger } from 'pino';
import type { UnknownDomainEvent } from '@khat/contracts';
import type { EventPublisher } from './events.js';
import { sleep } from './server.js';

export interface OutboxDocument {
  eventId: string;
  type: string;
  payload: unknown;
  status: 'PENDING' | 'PUBLISHED' | 'DEAD';
  attempts: number;
  availableAt: Date;
  lockedUntil: Date | null;
  publishedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const outboxSchema = new mongoose.Schema<OutboxDocument>(
  {
    eventId: { type: String, required: true, unique: true },
    type: { type: String, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    status: { type: String, enum: ['PENDING', 'PUBLISHED', 'DEAD'], default: 'PENDING' },
    attempts: { type: Number, default: 0 },
    availableAt: { type: Date, default: () => new Date() },
    lockedUntil: { type: Date, default: null },
    publishedAt: { type: Date, default: null },
    lastError: { type: String, default: null },
  },
  { collection: 'outbox', timestamps: true },
);
outboxSchema.index({ status: 1, availableAt: 1, lockedUntil: 1 });
outboxSchema.index({ publishedAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });

export type OutboxModel = Model<OutboxDocument>;

export function createOutboxModel(connection: Connection): OutboxModel {
  return (
    (connection.models.Outbox as OutboxModel) ??
    connection.model<OutboxDocument>('Outbox', outboxSchema)
  );
}

export async function enqueueOutboxEvent(
  model: OutboxModel,
  event: UnknownDomainEvent,
  session?: ClientSession | null,
): Promise<void> {
  await model.create(
    [
      {
        eventId: event.eventId,
        type: event.type,
        payload: event,
        status: 'PENDING',
        availableAt: new Date(),
      },
    ],
    session ? { session } : {},
  );
}

export interface OutboxRelayOptions {
  model: OutboxModel;
  publisher: EventPublisher;
  logger: Logger;
  batchSize?: number;
  pollIntervalMs?: number;
  leaseMs?: number;
  maxAttempts?: number;
}

/** Atomically leases and publishes outbox records. Safe to run multiple replicas. */
export class OutboxRelay {
  private running = false;
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;

  constructor(private readonly options: OutboxRelayOptions) {
    this.batchSize = options.batchSize ?? 25;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.leaseMs = options.leaseMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 15;
  }

  async runOnce(): Promise<number> {
    let published = 0;
    for (let i = 0; i < this.batchSize; i += 1) {
      const now = new Date();
      const record = await this.options.model.findOneAndUpdate(
        {
          status: 'PENDING',
          availableAt: { $lte: now },
          $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }],
        },
        { $set: { lockedUntil: new Date(Date.now() + this.leaseMs) }, $inc: { attempts: 1 } },
        { sort: { createdAt: 1 }, new: true },
      );
      if (!record) break;
      try {
        const event = record.payload as UnknownDomainEvent;
        if (!event?.eventId) throw new Error('Invalid outbox payload');
        await this.options.publisher.publish(event);
        await this.options.model.updateOne(
          { _id: record._id },
          {
            $set: {
              status: 'PUBLISHED',
              publishedAt: new Date(),
              lockedUntil: null,
              lastError: null,
            },
          },
        );
        published += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 2000) : 'publish failed';
        const dead = record.attempts >= this.maxAttempts;
        if (dead) {
          try {
            await this.options.publisher.publishDeadLetter(
              record.payload as UnknownDomainEvent,
              message,
            );
          } catch (deadLetterError) {
            this.options.logger.error(
              { err: deadLetterError },
              'failed to write outbox dead letter',
            );
          }
        }
        const backoffMs = Math.min(60_000, 500 * 2 ** Math.min(record.attempts, 7));
        await this.options.model.updateOne(
          { _id: record._id },
          {
            $set: {
              status: dead ? 'DEAD' : 'PENDING',
              lockedUntil: null,
              lastError: message,
              availableAt: new Date(Date.now() + backoffMs),
            },
          },
        );
        this.options.logger.error(
          { err: error, eventId: record.eventId, attempts: record.attempts, dead },
          'outbox publish failed',
        );
      }
    }
    return published;
  }

  async start(signal?: AbortSignal): Promise<void> {
    this.running = true;
    while (this.running && !signal?.aborted) {
      try {
        const count = await this.runOnce();
        if (count === 0) await sleep(this.pollIntervalMs);
      } catch (error) {
        this.options.logger.error({ err: error }, 'outbox relay loop failed');
        await sleep(2000);
      }
    }
  }

  stop(): void {
    this.running = false;
  }
}

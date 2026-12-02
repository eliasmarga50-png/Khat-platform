import { createHash, randomUUID } from 'node:crypto';
import type { ClientSession, Connection, Model } from 'mongoose';
import mongoose from 'mongoose';

export const GENESIS_HASH = '0'.repeat(64);

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Deterministic JSON so hashes survive key-order differences. */
export function canonicalJson(value: unknown): string {
  const normalise = (input: unknown): unknown => {
    if (input instanceof Date) return input.toISOString();
    if (Array.isArray(input)) return input.map(normalise);
    if (input && typeof input === 'object') {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, normalise(v)]),
      );
    }
    return input;
  };
  return JSON.stringify(normalise(value));
}

export function hashAuditEntry(previousHash: string, entry: Record<string, unknown>): string {
  return sha256(`${previousHash}\n${canonicalJson(entry)}`);
}

export interface AuditEntryInput {
  actorId: string | null;
  actorType: 'USER' | 'SYSTEM' | 'SERVICE';
  action: string;
  resourceType: string;
  resourceId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  occurredAt?: Date;
}

export interface AuditChainState {
  sequence: number;
  hash: string;
}

export function buildAuditEntry(
  input: AuditEntryInput,
  previous: AuditChainState,
): {
  sequence: number;
  previousHash: string;
  hash: string;
  actorId: string | null;
  actorType: string;
  action: string;
  resourceType: string;
  resourceId: string;
  before: unknown;
  after: unknown;
  reason: string | null;
  occurredAt: Date;
} {
  const occurredAt = input.occurredAt ?? new Date();
  const body = {
    sequence: previous.sequence + 1,
    actorId: input.actorId,
    actorType: input.actorType,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    before: input.before ?? null,
    after: input.after ?? null,
    reason: input.reason ?? null,
    occurredAt,
  };
  return {
    ...body,
    previousHash: previous.hash,
    hash: hashAuditEntry(previous.hash, body),
  };
}

export function verifyAuditChain(
  entries: Array<{ previousHash: string; hash: string; [key: string]: unknown }>,
  genesis = GENESIS_HASH,
): boolean {
  let previous = genesis;
  for (const entry of entries) {
    if (entry.previousHash !== previous) return false;
    const hash = entry.hash;
    const body = Object.fromEntries(
      Object.entries(entry).filter(([key]) => key !== 'hash' && key !== 'previousHash'),
    );
    if (hashAuditEntry(previous, body) !== hash) return false;
    previous = hash;
  }
  return true;
}

const auditSchema = new mongoose.Schema(
  {
    sequence: { type: Number, required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, default: null },
    actorType: { type: String, required: true },
    action: { type: String, required: true },
    resourceType: { type: String, required: true },
    resourceId: { type: String, required: true },
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
    reason: { type: String, default: null },
    previousHash: { type: String, required: true },
    hash: { type: String, required: true },
    occurredAt: { type: Date, required: true },
  },
  { collection: 'audit_log', timestamps: { createdAt: true, updatedAt: false } },
);
auditSchema.index({ resourceType: 1, resourceId: 1, sequence: 1 }, { unique: true });
auditSchema.index({ actorId: 1, occurredAt: -1 });

export type AuditDocument = mongoose.InferSchemaType<typeof auditSchema> & {
  _id: mongoose.Types.ObjectId;
};
export type AuditModel = Model<AuditDocument>;

export function createAuditModel(connection: Connection): AuditModel {
  return (
    (connection.models.AuditLog as AuditModel) ??
    connection.model<AuditDocument>('AuditLog', auditSchema)
  );
}

/** Appends an entry using optimistic sequence control; caller may pass a session. */
export async function appendAudit(
  model: AuditModel,
  input: AuditEntryInput,
  session?: ClientSession | null,
): Promise<{ hash: string; sequence: number }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const last = await model
      .findOne({ resourceType: input.resourceType, resourceId: input.resourceId })
      .sort({ sequence: -1 })
      .session(session ?? null)
      .lean();
    const previous = last
      ? { sequence: last.sequence, hash: last.hash }
      : { sequence: 0, hash: GENESIS_HASH };
    const entry = buildAuditEntry(
      { ...input, occurredAt: input.occurredAt ?? new Date() },
      previous,
    );
    try {
      await model.create([entry], { session: session ?? undefined });
      return { hash: entry.hash, sequence: entry.sequence };
    } catch (error) {
      const candidate = error as { code?: number };
      if (candidate.code !== 11000 || attempt === 4) throw error;
    }
  }
  throw new Error('Unable to append audit entry');
}

export function newRequestId(): string {
  return randomUUID();
}

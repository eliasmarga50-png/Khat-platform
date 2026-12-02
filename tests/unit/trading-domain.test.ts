import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { canonicalJson, GENESIS_HASH, sha256 } from '@khat/platform';
import {
  appendNegotiationHistory,
  appendOrderHistory,
  calculateAmountMinor,
  stageFor,
} from '../../services/trading/src/domain.js';
import type { NegotiationDocument, OrderDocument } from '../../services/trading/src/models.js';

describe('trading domain', () => {
  const actorId = new Types.ObjectId().toString();
  const occurredAt = new Date('2026-01-02T03:04:05.000Z');

  it('stores negotiation history actor IDs as ObjectIds without changing the hash payload', () => {
    const entry = appendNegotiationHistory(
      { history: [], lastHash: GENESIS_HASH } as Pick<NegotiationDocument, 'history' | 'lastHash'>,
      {
        action: 'CREATED',
        actorId,
        actorRole: 'EXPORTER',
        termsVersion: 1,
        terms: null,
        message: null,
        occurredAt,
      },
    );

    const hashBody = {
      sequence: 1,
      action: 'CREATED',
      actorId,
      actorRole: 'EXPORTER',
      termsVersion: 1,
      terms: null,
      message: null,
      occurredAt,
    };
    expect(entry.actorId).toBeInstanceOf(Types.ObjectId);
    expect(entry.actorId?.toString()).toBe(actorId);
    expect(entry.previousHash).toBe(GENESIS_HASH);
    expect(entry.hash).toBe(sha256(`${GENESIS_HASH}\n${canonicalJson(hashBody)}`));
  });

  it('continues the negotiation hash chain from the previous entry', () => {
    const first = appendNegotiationHistory(
      { history: [], lastHash: GENESIS_HASH } as Pick<NegotiationDocument, 'history' | 'lastHash'>,
      {
        action: 'CREATED',
        actorId,
        actorRole: 'EXPORTER',
        termsVersion: 1,
        terms: null,
        message: null,
        occurredAt,
      },
    );
    const second = appendNegotiationHistory(
      { history: [first], lastHash: first.hash } as Pick<
        NegotiationDocument,
        'history' | 'lastHash'
      >,
      {
        action: 'PROPOSED',
        actorId,
        actorRole: 'EXPORTER',
        termsVersion: 2,
        terms: null,
        message: 'Updated terms',
        occurredAt,
      },
    );
    expect(second.sequence).toBe(2);
    expect(second.previousHash).toBe(first.hash);
  });

  it('stores system negotiation history with a null actor', () => {
    const entry = appendNegotiationHistory(
      { history: [], lastHash: GENESIS_HASH } as Pick<NegotiationDocument, 'history' | 'lastHash'>,
      {
        action: 'EXPIRED',
        actorId: null,
        actorRole: null,
        termsVersion: null,
        terms: null,
        message: null,
        occurredAt,
      },
    );
    expect(entry.actorId).toBeNull();
  });

  it('stores order history actor IDs as ObjectIds and preserves deterministic hashing', () => {
    const entry = appendOrderHistory(
      { statusHistory: [], lastHash: GENESIS_HASH } as Pick<
        OrderDocument,
        'statusHistory' | 'lastHash'
      >,
      { from: null, to: 'PENDING_PAYMENT', actorId, reason: null, occurredAt },
    );
    const hashBody = {
      sequence: 1,
      from: null,
      to: 'PENDING_PAYMENT',
      actorId,
      reason: null,
      occurredAt,
    };
    expect(entry.actorId).toBeInstanceOf(Types.ObjectId);
    expect(entry.actorId?.toString()).toBe(actorId);
    expect(entry.hash).toBe(sha256(`${GENESIS_HASH}\n${canonicalJson(hashBody)}`));
  });

  it('calculates monetary minor units from price per kilogram and gram quantity', () => {
    expect(calculateAmountMinor(12500, 2500)).toBe(31250);
    expect(() => calculateAmountMinor(1.5, 1000)).toThrow('Invalid money or quantity');
  });

  it('keeps purchase and sale mapped to their separate trading workflows', () => {
    expect(stageFor('PURCHASE')).toBe('FARMER_TO_EXPORTER');
    expect(stageFor('SALE')).toBe('EXPORTER_TO_BUYER');
  });
});

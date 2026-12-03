import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { canonicalJson, GENESIS_HASH, sha256 } from '@khat/platform';
import {
  appendNegotiationHistory,
  appendOrderHistory,
  calculateAmountMinor,
  canTransitionOrderStatus,
  proposerRoleFor,
  stageFor,
  verifyNegotiationHistoryChain,
  verifyOrderHistoryChain,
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

  it('resolves proposer roles accurately for both trading stages', () => {
    const sellerId = new Types.ObjectId();
    const buyerId = new Types.ObjectId();

    expect(
      proposerRoleFor({ stage: 'FARMER_TO_EXPORTER', sellerId }, sellerId.toString()),
    ).toBe('FARMER_REP');
    expect(
      proposerRoleFor({ stage: 'FARMER_TO_EXPORTER', sellerId }, buyerId.toString()),
    ).toBe('EXPORTER');
    expect(
      proposerRoleFor({ stage: 'EXPORTER_TO_BUYER', sellerId }, sellerId.toString()),
    ).toBe('EXPORTER');
    expect(
      proposerRoleFor({ stage: 'EXPORTER_TO_BUYER', sellerId }, buyerId.toString()),
    ).toBe('BUYER');
  });

  it('verifies negotiation and order hash chains and enforces valid order transitions', () => {
    const firstNeg = appendNegotiationHistory(
      { history: [], lastHash: GENESIS_HASH } as Pick<NegotiationDocument, 'history' | 'lastHash'>,
      {
        action: 'NEGOTIATION_CREATED',
        actorId,
        actorRole: 'EXPORTER',
        termsVersion: 1,
        terms: null,
        message: 'Initial offer',
        occurredAt,
      },
    );
    const secondNeg = appendNegotiationHistory(
      { history: [firstNeg], lastHash: firstNeg.hash } as Pick<
        NegotiationDocument,
        'history' | 'lastHash'
      >,
      {
        action: 'COUNTER_OFFER_PROPOSED',
        actorId,
        actorRole: 'FARMER_REP',
        termsVersion: 2,
        terms: null,
        message: 'Counteroffer',
        occurredAt,
      },
    );
    expect(verifyNegotiationHistoryChain([firstNeg, secondNeg])).toBe(true);
    expect(
      verifyNegotiationHistoryChain([firstNeg, { ...secondNeg, message: 'Tampered' }]),
    ).toBe(false);

    const firstOrd = appendOrderHistory(
      { statusHistory: [], lastHash: GENESIS_HASH } as Pick<
        OrderDocument,
        'statusHistory' | 'lastHash'
      >,
      { from: null, to: 'CONFIRMED', actorId: null, reason: 'Created', occurredAt },
    );
    const secondOrd = appendOrderHistory(
      { statusHistory: [firstOrd], lastHash: firstOrd.hash } as Pick<
        OrderDocument,
        'statusHistory' | 'lastHash'
      >,
      { from: 'CONFIRMED', to: 'READY_FOR_HANDOVER', actorId, reason: 'Packed', occurredAt },
    );
    expect(verifyOrderHistoryChain([firstOrd, secondOrd])).toBe(true);
    expect(verifyOrderHistoryChain([firstOrd, { ...secondOrd, to: 'COMPLETED' }])).toBe(false);

    expect(canTransitionOrderStatus('PENDING_PAYMENT', 'CONFIRMED')).toBe(true);
    expect(canTransitionOrderStatus('CONFIRMED', 'COMPLETED')).toBe(false);
    expect(canTransitionOrderStatus('COMPLETED', 'CANCELLED')).toBe(false);
  });
});

import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import type {
  OrderStatus,
  PaymentPolicyView,
  Role,
  TradeTerms,
  TransactionStage,
} from '@khat/contracts';
import type { BaseEnv } from '@khat/platform';
import { canonicalJson, sha256, GENESIS_HASH } from '@khat/platform';
import type { TradingEnv } from './config.js';
import type {
  NegotiationDocument,
  NegotiationHistoryDocument,
  OrderDocument,
  OrderHistoryDocument,
} from './models.js';

export function calculateAmountMinor(pricePerKgMinor: number, quantityGrams: number): number {
  if (!Number.isSafeInteger(pricePerKgMinor) || !Number.isSafeInteger(quantityGrams)) {
    throw new Error('Invalid money or quantity');
  }
  const amount = Math.round((pricePerKgMinor * quantityGrams) / 1000);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('Order amount is out of range');
  return amount;
}

export function orderReference(type: 'PURCHASE' | 'SALE', now = new Date()): string {
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  return `KT-${type === 'PURCHASE' ? 'P' : 'S'}-${date}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

export function acceptanceEvidence(input: {
  negotiationId: string;
  termsVersion: number;
  terms: TradeTerms;
  userId: string;
  role: Role;
}): string {
  return sha256(canonicalJson(input));
}

export function appendNegotiationHistory(
  negotiation: Pick<NegotiationDocument, 'history' | 'lastHash'>,
  input: {
    action: NegotiationHistoryDocument['action'];
    actorId: string | null;
    actorRole: Role | null;
    termsVersion: number | null;
    terms: TradeTerms | null;
    message: string | null;
    occurredAt?: Date;
  },
): NegotiationHistoryDocument {
  const previous = negotiation.history.at(-1);
  const previousHash = previous?.hash ?? negotiation.lastHash ?? GENESIS_HASH;
  const body = {
    sequence: (previous?.sequence ?? 0) + 1,
    action: input.action,
    actorId: input.actorId,
    actorRole: input.actorRole,
    termsVersion: input.termsVersion,
    terms: input.terms,
    message: input.message,
    occurredAt: input.occurredAt ?? new Date(),
  };
  return {
    ...body,
    actorId: input.actorId ? new Types.ObjectId(input.actorId) : null,
    previousHash,
    hash: sha256(`${previousHash}\n${canonicalJson(body)}`),
  };
}

export function appendOrderHistory(
  order: Pick<OrderDocument, 'statusHistory' | 'lastHash'>,
  input: {
    from: OrderStatus | null;
    to: OrderStatus;
    actorId: string | null;
    reason: string | null;
    occurredAt?: Date;
  },
): OrderHistoryDocument {
  const previous = order.statusHistory.at(-1);
  const previousHash = previous?.hash ?? order.lastHash ?? GENESIS_HASH;
  const body = {
    sequence: (previous?.sequence ?? 0) + 1,
    from: input.from,
    to: input.to,
    actorId: input.actorId,
    reason: input.reason,
    occurredAt: input.occurredAt ?? new Date(),
  };
  return {
    ...body,
    actorId: input.actorId ? new Types.ObjectId(input.actorId) : null,
    previousHash,
    hash: sha256(`${previousHash}\n${canonicalJson(body)}`),
  };
}

export function paymentPolicyFor(
  env: BaseEnv & TradingEnv,
  type: 'PURCHASE' | 'SALE',
): PaymentPolicyView {
  const providers = env.PAYMENT_ALLOWED_PROVIDERS.filter(
    (provider): provider is 'CHAPA' | 'TELEBIRR' => provider === 'CHAPA' || provider === 'TELEBIRR',
  );
  const currencies = env.PAYMENT_SUPPORTED_CURRENCIES.map((currency) => currency.toUpperCase());
  return {
    stage: type === 'PURCHASE' ? 'FARMER_TO_EXPORTER' : 'EXPORTER_TO_BUYER',
    required:
      type === 'PURCHASE'
        ? env.PAYMENTS_FARMER_TO_EXPORTER_REQUIRED
        : env.PAYMENTS_EXPORTER_TO_BUYER_REQUIRED,
    payerRole: type === 'PURCHASE' ? 'EXPORTER' : 'BUYER',
    payeeRole: type === 'PURCHASE' ? 'FARMER_REP' : 'EXPORTER',
    allowedProviders: providers,
    currencies,
  };
}

export function paymentSupports(policy: PaymentPolicyView, currency: string): boolean {
  return policy.currencies.includes(currency.toUpperCase()) && policy.allowedProviders.length > 0;
}

export function stageFor(type: 'PURCHASE' | 'SALE'): TransactionStage {
  return type === 'PURCHASE' ? 'FARMER_TO_EXPORTER' : 'EXPORTER_TO_BUYER';
}

export function proposerRoleFor(
  negotiation: Pick<NegotiationDocument, 'stage' | 'sellerId'>,
  actorId: string,
): Role {
  const isSeller = negotiation.sellerId.toString() === actorId;
  if (negotiation.stage === 'FARMER_TO_EXPORTER') {
    return isSeller ? 'FARMER_REP' : 'EXPORTER';
  }
  return isSeller ? 'EXPORTER' : 'BUYER';
}

const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['READY_FOR_HANDOVER', 'CANCELLED'],
  READY_FOR_HANDOVER: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: ['REFUNDED' as never].filter(() => false),
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

export function verifyNegotiationHistoryChain(
  entries: NegotiationHistoryDocument[],
  genesis = GENESIS_HASH,
): boolean {
  let previous = genesis;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.sequence !== i + 1 || entry.previousHash !== previous) return false;
    const body = {
      sequence: entry.sequence,
      action: entry.action,
      actorId: entry.actorId ? entry.actorId.toString() : null,
      actorRole: entry.actorRole,
      termsVersion: entry.termsVersion,
      terms: entry.terms,
      message: entry.message,
      occurredAt: entry.occurredAt,
    };
    if (sha256(`${previous}\n${canonicalJson(body)}`) !== entry.hash) return false;
    previous = entry.hash;
  }
  return true;
}

export function verifyOrderHistoryChain(
  entries: OrderHistoryDocument[],
  genesis = GENESIS_HASH,
): boolean {
  let previous = genesis;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.sequence !== i + 1 || entry.previousHash !== previous) return false;
    const body = {
      sequence: entry.sequence,
      from: entry.from,
      to: entry.to,
      actorId: entry.actorId ? entry.actorId.toString() : null,
      reason: entry.reason,
      occurredAt: entry.occurredAt,
    };
    if (sha256(`${previous}\n${canonicalJson(body)}`) !== entry.hash) return false;
    previous = entry.hash;
  }
  return true;
}

export function allowedNegotiationActions(
  negotiation: NegotiationDocument,
  userId: string,
): Array<'PROPOSE' | 'ACCEPT' | 'DECLINE' | 'WITHDRAW'> {
  if (
    negotiation.status !== 'OPEN' ||
    negotiation.expiresAt.getTime() <= Date.now() ||
    !(negotiation.sellerId.toString() === userId || negotiation.buyerId.toString() === userId)
  ) {
    return [];
  }
  if (negotiation.currentTurnUserId?.toString() === userId) {
    return ['PROPOSE', 'ACCEPT', 'DECLINE', 'WITHDRAW'];
  }
  return ['DECLINE', 'WITHDRAW'];
}

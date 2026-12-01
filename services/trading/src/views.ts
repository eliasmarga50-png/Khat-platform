import type { NegotiationView, OrderView } from '@khat/contracts';
import { allowedNegotiationActions } from './domain.js';
import type { NegotiationDocument, OrderDocument } from './models.js';

export function negotiationView(
  negotiation: NegotiationDocument,
  userId: string,
): NegotiationView {
  return {
    id: negotiation._id.toString(),
    stage: negotiation.stage,
    status: negotiation.status,
    sellerId: negotiation.sellerId.toString(),
    buyerId: negotiation.buyerId.toString(),
    createdBy: negotiation.createdBy.toString(),
    listingId: negotiation.listingId?.toString() ?? null,
    offerId: negotiation.offerId?.toString() ?? null,
    currentTerms: negotiation.currentTerms,
    termsVersion: negotiation.termsVersion,
    currentTurnUserId: negotiation.currentTurnUserId?.toString() ?? null,
    orderId: negotiation.orderId?.toString() ?? null,
    expiresAt: negotiation.expiresAt.toISOString(),
    history: negotiation.history.map((entry) => ({
      sequence: entry.sequence,
      action: entry.action as NegotiationView['history'][number]['action'],
      actorId: entry.actorId?.toString() ?? null,
      actorRole: entry.actorRole,
      termsVersion: entry.termsVersion,
      terms: entry.terms,
      message: entry.message,
      occurredAt: entry.occurredAt.toISOString(),
      previousHash: entry.previousHash,
      hash: entry.hash,
    })),
    allowedActions: allowedNegotiationActions(negotiation, userId),
    createdAt: negotiation.createdAt.toISOString(),
    updatedAt: negotiation.updatedAt.toISOString(),
  };
}

export function orderView(order: OrderDocument): OrderView {
  return {
    id: order._id.toString(),
    reference: order.reference,
    type: order.type,
    negotiationId: order.negotiationId.toString(),
    sellerId: order.sellerId.toString(),
    buyerId: order.buyerId.toString(),
    listingId: order.listingId?.toString() ?? null,
    offerId: order.offerId?.toString() ?? null,
    terms: order.terms,
    amountMinor: order.amountMinor,
    currency: order.currency,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentRequired: order.paymentRequired,
    paymentIntentId: order.paymentIntentId,
    reservationId: order.reservationId,
    acceptances: order.acceptances.map((entry) => ({
      userId: entry.userId.toString(),
      role: entry.role,
      acceptedAt: entry.acceptedAt.toISOString(),
      termsVersion: entry.termsVersion,
      evidenceHash: entry.evidenceHash,
    })),
    statusHistory: order.statusHistory.map((entry) => ({
      sequence: entry.sequence,
      from: entry.from as OrderView['statusHistory'][number]['from'],
      to: entry.to as OrderView['statusHistory'][number]['to'],
      actorId: entry.actorId?.toString() ?? null,
      reason: entry.reason,
      occurredAt: entry.occurredAt.toISOString(),
      previousHash: entry.previousHash,
      hash: entry.hash,
    })),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}

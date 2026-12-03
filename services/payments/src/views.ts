import type { PaymentIntentView } from '@khat/contracts';
import type { PaymentIntentDocument } from './models.js';

export function paymentIntentView(intent: PaymentIntentDocument): PaymentIntentView {
  return {
    id: intent._id.toString(),
    reference: intent.reference,
    stage: intent.stage,
    orderId: intent.orderId.toString(),
    orderType: intent.orderType,
    payerId: intent.payerId.toString(),
    payeeId: intent.payeeId.toString(),
    amountMinor: intent.amountMinor,
    currency: intent.currency,
    provider: intent.provider,
    status: intent.status,
    providerReference: intent.providerReference,
    checkoutUrl: intent.checkoutUrl,
    failure: intent.failure
      ? {
          code: intent.failure.code,
          message: intent.failure.message,
          occurredAt: intent.failure.occurredAt.toISOString(),
        }
      : null,
    attempts: intent.attempts.map((attempt) => ({
      id: attempt._id.toString(),
      provider: attempt.provider,
      status: attempt.status,
      providerReference: attempt.providerReference,
      errorCode: attempt.errorCode,
      createdAt: attempt.createdAt.toISOString(),
      updatedAt: attempt.updatedAt.toISOString(),
    })),
    refunds: intent.refunds.map((refund) => ({
      id: refund._id.toString(),
      amountMinor: refund.amountMinor,
      status: refund.status,
      reason: refund.reason,
      providerReference: refund.providerReference,
      createdAt: refund.createdAt.toISOString(),
      updatedAt: refund.updatedAt.toISOString(),
    })),
    expiresAt: intent.expiresAt.toISOString(),
    createdAt: intent.createdAt.toISOString(),
    updatedAt: intent.updatedAt.toISOString(),
  };
}

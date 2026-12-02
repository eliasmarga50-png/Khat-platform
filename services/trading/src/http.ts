import { z } from 'zod';
import type { Logger } from 'pino';
import type { ClientSession } from 'mongoose';
import {
  InternalUserContextSchema,
  PaymentIntentViewSchema,
  objectIdSchema,
  reservationResultSchema,
} from '@khat/contracts';
import {
  AppError,
  appendAudit,
  authenticate,
  type BaseEnv,
  type ServiceClient,
} from '@khat/platform';
import type { TradingEnv } from './config.js';
import type { TradingDb } from './db.js';

export interface TradingRuntime {
  env: BaseEnv & TradingEnv;
  logger: Logger;
  db: TradingDb;
  identity: ServiceClient;
  listings: ServiceClient;
  payments: ServiceClient;
}

export const SupplyContextSchema = z.object({
  id: objectIdSchema,
  representativeId: objectIdSchema,
  stationId: objectIdSchema,
  stationName: z.string(),
  quantityGrams: z.number().int(),
  reservedGrams: z.number().int(),
  soldGrams: z.number().int(),
  remainingGrams: z.number().int(),
  status: z.string(),
  expiresAt: z.string(),
  availableAt: z.string(),
});
export type SupplyContext = z.infer<typeof SupplyContextSchema>;

export const OfferContextSchema = z.object({
  offerId: objectIdSchema,
  exporterId: objectIdSchema,
  remainingGrams: z.number().int(),
  pricePerKgMinor: z.number().int(),
  currency: z.string(),
  availableUntil: z.string(),
  status: z.string(),
});
export type OfferContext = z.infer<typeof OfferContextSchema>;

export function authMiddleware(runtime: TradingRuntime) {
  return authenticate({
    publicKey: runtime.env.JWT_PUBLIC_KEY,
    issuer: runtime.env.JWT_ISSUER,
    audience: runtime.env.JWT_AUDIENCE,
    accessTtlSeconds: runtime.env.JWT_ACCESS_TTL_SECONDS,
  });
}

export async function audit(
  runtime: TradingRuntime,
  input: {
    actorId: string | null;
    actorType?: 'USER' | 'SYSTEM' | 'SERVICE';
    action: string;
    resourceType: string;
    resourceId: string;
    before?: unknown;
    after?: unknown;
    reason?: string | null;
  },
  session: ClientSession | null,
): Promise<void> {
  await appendAudit(
    runtime.db.audit,
    {
      actorId: input.actorId,
      actorType: input.actorType ?? 'USER',
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      before: input.before,
      after: input.after,
      reason: input.reason ?? null,
    },
    session,
  );
}

export async function identityContext(runtime: TradingRuntime, userId: string) {
  return runtime.identity.request({
    baseUrl: runtime.env.IDENTITY_SERVICE_URL,
    method: 'GET',
    path: `/internal/users/${userId}/context`,
    schema: InternalUserContextSchema,
  });
}

export async function assertVerifiedExporter(runtime: TradingRuntime, userId: string) {
  const context = await identityContext(runtime, userId);
  if (context.role !== 'EXPORTER' || context.status !== 'ACTIVE') {
    throw AppError.forbidden('Exporter account is not active');
  }
  if (context.exporterVerificationStatus !== 'APPROVED') {
    throw new AppError(403, 'EXPORTER_NOT_VERIFIED', 'Exporter license is not approved');
  }
  return context;
}

export async function supplyContext(runtime: TradingRuntime, supplyId: string) {
  return runtime.listings.request({
    baseUrl: runtime.env.LISTINGS_SERVICE_URL,
    method: 'GET',
    path: `/internal/supplies/${supplyId}`,
    schema: SupplyContextSchema,
  });
}

export async function offerContext(runtime: TradingRuntime, offerId: string) {
  return runtime.listings.request({
    baseUrl: runtime.env.LISTINGS_SERVICE_URL,
    method: 'GET',
    path: `/internal/offers/${offerId}/purchase-validation`,
    schema: OfferContextSchema,
  });
}

export async function reserve(
  runtime: TradingRuntime,
  input: {
    resourceType: 'SUPPLY' | 'OFFER';
    resourceId: string;
    orderId: string;
    quantityGrams: number;
  },
) {
  return runtime.listings.request({
    baseUrl: runtime.env.LISTINGS_SERVICE_URL,
    method: 'POST',
    path: '/internal/reservations',
    body: input,
    idempotencyKey: `reserve:${input.orderId}`,
    schema: reservationResultSchema,
  });
}

export async function releaseReservation(
  runtime: TradingRuntime,
  reservationId: string,
  reason: string,
) {
  return runtime.listings.request({
    baseUrl: runtime.env.LISTINGS_SERVICE_URL,
    method: 'POST',
    path: `/internal/reservations/${reservationId}/release`,
    body: { reason },
    idempotencyKey: `release:${reservationId}`,
    schema: reservationResultSchema,
  });
}

export async function consumeReservation(runtime: TradingRuntime, reservationId: string) {
  return runtime.listings.request({
    baseUrl: runtime.env.LISTINGS_SERVICE_URL,
    method: 'POST',
    path: `/internal/reservations/${reservationId}/consume`,
    idempotencyKey: `consume:${reservationId}`,
    schema: reservationResultSchema,
  });
}

export async function createPaymentIntent(
  runtime: TradingRuntime,
  input: {
    orderId: string;
    orderType: 'PURCHASE' | 'SALE';
    stage: 'FARMER_TO_EXPORTER' | 'EXPORTER_TO_BUYER';
    payerId: string;
    payeeId: string;
    amountMinor: number;
    currency: string;
    provider: 'CHAPA' | 'TELEBIRR';
    description: string;
  },
) {
  return runtime.payments.request({
    baseUrl: runtime.env.PAYMENTS_SERVICE_URL,
    method: 'POST',
    path: '/internal/payments/intents',
    body: input,
    idempotencyKey: `payment:${input.orderId}:${input.provider}`,
    schema: PaymentIntentViewSchema,
  });
}

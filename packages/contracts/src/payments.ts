import { z } from 'zod';
import {
  currencySchema,
  isoDateSchema,
  moneyMinorSchema,
  objectIdSchema,
  paginationQuerySchema,
  transactionStageSchema,
} from './common.js';

export const PaymentProvider = {
  CHAPA: 'CHAPA',
  TELEBIRR: 'TELEBIRR',
} as const;
export type PaymentProvider = (typeof PaymentProvider)[keyof typeof PaymentProvider];
export const paymentProviderSchema = z.enum(['CHAPA', 'TELEBIRR']);

export const PaymentIntentStatus = {
  CREATED: 'CREATED',
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  REFUNDED: 'REFUNDED',
  PARTIALLY_REFUNDED: 'PARTIALLY_REFUNDED',
} as const;
export type PaymentIntentStatus =
  (typeof PaymentIntentStatus)[keyof typeof PaymentIntentStatus];
export const paymentIntentStatusSchema = z.enum([
  'CREATED',
  'PENDING',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
  'PARTIALLY_REFUNDED',
]);

export const PaymentMode = { SANDBOX: 'SANDBOX', PRODUCTION: 'PRODUCTION' } as const;
export type PaymentMode = (typeof PaymentMode)[keyof typeof PaymentMode];

export const PaymentFailureSchema = z.object({
  code: z.string(),
  message: z.string(),
  occurredAt: isoDateSchema,
});
export const PaymentAttemptViewSchema = z.object({
  id: objectIdSchema,
  provider: paymentProviderSchema,
  status: z.enum(['INITIATED', 'PENDING', 'SUCCEEDED', 'FAILED']),
  providerReference: z.string().nullable(),
  errorCode: z.string().nullable(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export const RefundViewSchema = z.object({
  id: objectIdSchema,
  amountMinor: z.number().int(),
  status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED']),
  reason: z.string(),
  providerReference: z.string().nullable(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export const PaymentIntentViewSchema = z.object({
  id: objectIdSchema,
  reference: z.string(),
  stage: transactionStageSchema,
  orderId: objectIdSchema,
  orderType: z.enum(['PURCHASE', 'SALE']),
  payerId: objectIdSchema,
  payeeId: objectIdSchema,
  amountMinor: z.number().int(),
  currency: z.string(),
  provider: paymentProviderSchema,
  status: paymentIntentStatusSchema,
  providerReference: z.string().nullable(),
  checkoutUrl: z.string().nullable(),
  failure: PaymentFailureSchema.nullable(),
  attempts: z.array(PaymentAttemptViewSchema),
  refunds: z.array(RefundViewSchema),
  expiresAt: isoDateSchema,
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type PaymentIntentView = z.infer<typeof PaymentIntentViewSchema>;

export const createPaymentIntentSchema = z.object({
  orderId: objectIdSchema,
  orderType: z.enum(['PURCHASE', 'SALE']),
  stage: transactionStageSchema,
  payerId: objectIdSchema,
  payeeId: objectIdSchema,
  amountMinor: moneyMinorSchema.min(1),
  currency: currencySchema,
  provider: paymentProviderSchema,
  description: z.string().trim().min(1).max(200),
});
export type CreatePaymentIntentInput = z.infer<typeof createPaymentIntentSchema>;

export const paymentQuerySchema = paginationQuerySchema.extend({
  orderId: objectIdSchema.optional(),
  status: paymentIntentStatusSchema.optional(),
  provider: paymentProviderSchema.optional(),
});

export const refundRequestSchema = z.object({
  amountMinor: moneyMinorSchema.min(1),
  reason: z.string().trim().min(5).max(1000),
});
export type RefundRequest = z.infer<typeof refundRequestSchema>;

export const providerConfigViewSchema = z.object({
  provider: paymentProviderSchema,
  enabled: z.boolean(),
  mode: z.enum(['SANDBOX', 'PRODUCTION']),
  configured: z.boolean(),
  currencies: z.array(z.string()),
  refundsSupported: z.boolean(),
  warnings: z.array(z.string()),
});
export const paymentPolicyConfigSchema = z.object({
  stage: transactionStageSchema,
  required: z.boolean(),
  payerRole: z.enum(['ADMIN', 'FARMER_REP', 'EXPORTER', 'BUYER']),
  payeeRole: z.enum(['ADMIN', 'FARMER_REP', 'EXPORTER', 'BUYER']),
  allowedProviders: z.array(paymentProviderSchema),
  currencies: z.array(z.string()),
});
export const paymentConfigViewSchema = z.object({
  policies: z.array(paymentPolicyConfigSchema),
  providers: z.array(providerConfigViewSchema),
  notes: z.array(z.string()),
});
export type PaymentConfigView = z.infer<typeof paymentConfigViewSchema>;

export const callbackEvidenceSchema = z.object({
  provider: paymentProviderSchema,
  reference: z.string(),
  providerReference: z.string(),
  status: z.enum(['SUCCEEDED', 'FAILED', 'PENDING']),
  amountMinor: z.number().int(),
  currency: z.string(),
  paidAt: isoDateSchema.nullable(),
  rawEventHash: z.string(),
});
export type CallbackEvidence = z.infer<typeof callbackEvidenceSchema>;

export const webhookResultSchema = z.object({
  received: z.literal(true),
  duplicate: z.boolean(),
  verified: z.boolean(),
});

export const internalPaymentOrderSchema = z.object({
  id: objectIdSchema,
  type: z.enum(['PURCHASE', 'SALE']),
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  status: z.string(),
  paymentStatus: z.string(),
  paymentRequired: z.boolean(),
  amountMinor: z.number().int(),
  currency: z.string(),
  paymentIntentId: z.string().nullable(),
});
export type InternalPaymentOrder = z.infer<typeof internalPaymentOrderSchema>;

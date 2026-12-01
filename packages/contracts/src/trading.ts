import { z } from 'zod';
import {
  currencySchema,
  isoDateSchema,
  moneyMinorSchema,
  objectIdSchema,
  paginationQuerySchema,
  roleSchema,
  transactionStageSchema,
  quantityGramsSchema,
} from './common.js';

export const NegotiationStatus = {
  OPEN: 'OPEN',
  ACCEPTED: 'ACCEPTED',
  DECLINED: 'DECLINED',
  WITHDRAWN: 'WITHDRAWN',
  EXPIRED: 'EXPIRED',
} as const;
export type NegotiationStatus = (typeof NegotiationStatus)[keyof typeof NegotiationStatus];
export const negotiationStatusSchema = z.enum([
  'OPEN',
  'ACCEPTED',
  'DECLINED',
  'WITHDRAWN',
  'EXPIRED',
]);

export const TradeTermsSchema = z.object({
  quantityGrams: quantityGramsSchema,
  pricePerKgMinor: moneyMinorSchema.min(1, 'Price must be greater than zero'),
  currency: currencySchema,
  qualityRequirements: z.string().trim().min(1).max(2000),
  collectionTerms: z.string().trim().min(1).max(1000),
  deliveryTerms: z.string().trim().min(1).max(1000),
});
export type TradeTerms = z.infer<typeof TradeTermsSchema>;

export const createNegotiationSchema = z.object({
  stage: transactionStageSchema,
  resourceId: objectIdSchema,
  terms: TradeTermsSchema,
  message: z.string().trim().max(2000).optional(),
});
export type CreateNegotiationInput = z.infer<typeof createNegotiationSchema>;

export const proposeTermsSchema = z.object({
  termsVersion: z.number().int().positive(),
  terms: TradeTermsSchema,
  message: z.string().trim().max(2000).optional(),
});
export type ProposeTermsInput = z.infer<typeof proposeTermsSchema>;

export const acceptTermsSchema = z.object({
  termsVersion: z.number().int().positive(),
  note: z.string().trim().max(1000).optional(),
});
export const declineNegotiationSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
});
export type DeclineNegotiationInput = z.infer<typeof declineNegotiationSchema>;

export const NegotiationHistoryEntrySchema = z.object({
  sequence: z.number().int().positive(),
  action: z.enum([
    'NEGOTIATION_CREATED',
    'OFFER_PROPOSED',
    'COUNTER_OFFER_PROPOSED',
    'TERMS_ACCEPTED',
    'DECLINED',
    'WITHDRAWN',
    'EXPIRED',
    'ORDER_CREATED',
  ]),
  actorId: objectIdSchema.nullable(),
  actorRole: roleSchema.nullable(),
  termsVersion: z.number().int().positive().nullable(),
  terms: TradeTermsSchema.nullable(),
  message: z.string().nullable(),
  occurredAt: isoDateSchema,
  previousHash: z.string(),
  hash: z.string(),
});
export type NegotiationHistoryEntry = z.infer<typeof NegotiationHistoryEntrySchema>;

export const NegotiationViewSchema = z.object({
  id: objectIdSchema,
  stage: transactionStageSchema,
  status: negotiationStatusSchema,
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  createdBy: objectIdSchema,
  listingId: objectIdSchema.nullable(),
  offerId: objectIdSchema.nullable(),
  currentTerms: TradeTermsSchema,
  termsVersion: z.number().int().positive(),
  currentTurnUserId: objectIdSchema.nullable(),
  orderId: objectIdSchema.nullable(),
  expiresAt: isoDateSchema,
  history: z.array(NegotiationHistoryEntrySchema),
  allowedActions: z.array(z.enum(['PROPOSE', 'ACCEPT', 'DECLINE', 'WITHDRAW'])),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type NegotiationView = z.infer<typeof NegotiationViewSchema>;

export const negotiationQuerySchema = paginationQuerySchema.extend({
  stage: transactionStageSchema.optional(),
  status: negotiationStatusSchema.optional(),
  role: z.enum(['buyer', 'seller']).optional(),
});

export const OrderStatus = {
  PENDING_PAYMENT: 'PENDING_PAYMENT',
  CONFIRMED: 'CONFIRMED',
  READY_FOR_HANDOVER: 'READY_FOR_HANDOVER',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
} as const;
export type OrderStatus = (typeof OrderStatus)[keyof typeof OrderStatus];
export const orderStatusSchema = z.enum([
  'PENDING_PAYMENT',
  'CONFIRMED',
  'READY_FOR_HANDOVER',
  'COMPLETED',
  'CANCELLED',
]);

export const OrderPaymentStatus = {
  NOT_REQUIRED: 'NOT_REQUIRED',
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  PAID: 'PAID',
  FAILED: 'FAILED',
  REFUNDED: 'REFUNDED',
} as const;
export type OrderPaymentStatus =
  (typeof OrderPaymentStatus)[keyof typeof OrderPaymentStatus];
export const orderPaymentStatusSchema = z.enum([
  'NOT_REQUIRED',
  'PENDING',
  'PROCESSING',
  'PAID',
  'FAILED',
  'REFUNDED',
]);

export const OrderAcceptanceSchema = z.object({
  userId: objectIdSchema,
  role: roleSchema,
  acceptedAt: isoDateSchema,
  termsVersion: z.number().int().positive(),
  evidenceHash: z.string(),
});
export type OrderAcceptance = z.infer<typeof OrderAcceptanceSchema>;

export const OrderStatusHistorySchema = z.object({
  sequence: z.number().int().positive(),
  from: orderStatusSchema.nullable(),
  to: orderStatusSchema,
  actorId: objectIdSchema.nullable(),
  reason: z.string().nullable(),
  occurredAt: isoDateSchema,
  previousHash: z.string(),
  hash: z.string(),
});
export type OrderStatusHistory = z.infer<typeof OrderStatusHistorySchema>;

export const OrderViewSchema = z.object({
  id: objectIdSchema,
  reference: z.string(),
  type: z.enum(['PURCHASE', 'SALE']),
  negotiationId: objectIdSchema,
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  listingId: objectIdSchema.nullable(),
  offerId: objectIdSchema.nullable(),
  terms: TradeTermsSchema,
  amountMinor: z.number().int(),
  currency: z.string(),
  status: orderStatusSchema,
  paymentStatus: orderPaymentStatusSchema,
  paymentRequired: z.boolean(),
  paymentIntentId: z.string().nullable(),
  reservationId: z.string().nullable(),
  acceptances: z.array(OrderAcceptanceSchema),
  statusHistory: z.array(OrderStatusHistorySchema),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type OrderView = z.infer<typeof OrderViewSchema>;

export const orderQuerySchema = paginationQuerySchema.extend({
  type: z.enum(['PURCHASE', 'SALE']).optional(),
  status: orderStatusSchema.optional(),
  role: z.enum(['buyer', 'seller']).optional(),
});

export const initiateOrderPaymentSchema = z.object({
  provider: z.enum(['CHAPA', 'TELEBIRR']),
});
export type InitiateOrderPaymentInput = z.infer<typeof initiateOrderPaymentSchema>;

export const orderActionSchema = z.object({
  reason: z.string().trim().max(1000).optional(),
});

export const orderReadySchema = z.object({
  handoverLocation: z.string().trim().max(500).optional(),
  note: z.string().trim().max(1000).optional(),
});

export const createOrderInputSchema = z.object({
  negotiationId: objectIdSchema,
  termsVersion: z.number().int().positive(),
  actorId: objectIdSchema,
  correlationId: z.string(),
});

export const InternalOrderViewSchema = OrderViewSchema.pick({
  id: true,
  reference: true,
  type: true,
  sellerId: true,
  buyerId: true,
  listingId: true,
  offerId: true,
  terms: true,
  amountMinor: true,
  currency: true,
  status: true,
  paymentStatus: true,
  createdAt: true,
});
export type InternalOrderView = z.infer<typeof InternalOrderViewSchema>;

export const paymentPolicyViewSchema = z.object({
  stage: transactionStageSchema,
  required: z.boolean(),
  payerRole: roleSchema,
  payeeRole: roleSchema,
  allowedProviders: z.array(z.enum(['CHAPA', 'TELEBIRR'])),
  currencies: z.array(z.string()),
});
export type PaymentPolicyView = z.infer<typeof paymentPolicyViewSchema>;

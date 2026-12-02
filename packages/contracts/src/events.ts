import { z } from 'zod';
import {
  isoDateSchema,
  moneyMinorSchema,
  objectIdSchema,
  roleSchema,
  transactionStageSchema,
  userStatusSchema,
} from './common.js';
import { orderStatusSchema, paymentPolicyViewSchema } from './trading.js';
import { paymentIntentStatusSchema, paymentProviderSchema } from './payments.js';

export const EventType = {
  USER_REGISTERED: 'identity.user.registered',
  USER_STATUS_CHANGED: 'identity.user.status_changed',
  LICENSE_SUBMITTED: 'identity.exporter_license.submitted',
  LICENSE_REVIEWED: 'identity.exporter_license.reviewed',
  SUPPLY_CREATED: 'listing.supply.created',
  SUPPLY_UPDATED: 'listing.supply.updated',
  SUPPLY_PUBLISHED: 'listing.supply.published',
  SUPPLY_WITHDRAWN: 'listing.supply.withdrawn',
  SUPPLY_EXPIRING: 'listing.supply.expiring',
  SUPPLY_EXPIRED: 'listing.supply.expired',
  OFFER_CREATED: 'listing.offer.created',
  OFFER_UPDATED: 'listing.offer.updated',
  OFFER_PUBLISHED: 'listing.offer.published',
  OFFER_WITHDRAWN: 'listing.offer.withdrawn',
  OFFER_EXPIRING: 'listing.offer.expiring',
  OFFER_EXPIRED: 'listing.offer.expired',
  NEGOTIATION_CREATED: 'trading.negotiation.created',
  OFFER_PROPOSED: 'trading.negotiation.offer_proposed',
  TERMS_ACCEPTED: 'trading.negotiation.terms_accepted',
  NEGOTIATION_DECLINED: 'trading.negotiation.declined',
  NEGOTIATION_WITHDRAWN: 'trading.negotiation.withdrawn',
  NEGOTIATION_EXPIRED: 'trading.negotiation.expired',
  ORDER_CREATED: 'trading.order.created',
  ORDER_STATUS_CHANGED: 'trading.order.status_changed',
  ORDER_COMPLETED: 'trading.order.completed',
  ORDER_CANCELLED: 'trading.order.cancelled',
  PAYMENT_INTENT_CREATED: 'payment.intent.created',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  PAYMENT_FAILED: 'payment.failed',
  PAYMENT_REFUNDED: 'payment.refunded',
} as const;
export type EventType = (typeof EventType)[keyof typeof EventType];

export const eventTypeSchema = z.enum([
  'identity.user.registered',
  'identity.user.status_changed',
  'identity.exporter_license.submitted',
  'identity.exporter_license.reviewed',
  'listing.supply.created',
  'listing.supply.updated',
  'listing.supply.published',
  'listing.supply.withdrawn',
  'listing.supply.expiring',
  'listing.supply.expired',
  'listing.offer.created',
  'listing.offer.updated',
  'listing.offer.published',
  'listing.offer.withdrawn',
  'listing.offer.expiring',
  'listing.offer.expired',
  'trading.negotiation.created',
  'trading.negotiation.offer_proposed',
  'trading.negotiation.terms_accepted',
  'trading.negotiation.declined',
  'trading.negotiation.withdrawn',
  'trading.negotiation.expired',
  'trading.order.created',
  'trading.order.status_changed',
  'trading.order.completed',
  'trading.order.cancelled',
  'payment.intent.created',
  'payment.succeeded',
  'payment.failed',
  'payment.refunded',
]);

const userRegistered = z.object({
  userId: objectIdSchema,
  role: roleSchema,
});
const userStatusChanged = z.object({
  userId: objectIdSchema,
  status: userStatusSchema,
  changedBy: objectIdSchema,
  reason: z.string(),
});
const licenseSubmitted = z.object({
  licenseId: objectIdSchema,
  exporterId: objectIdSchema,
  licenseNumber: z.string(),
  expiresAt: isoDateSchema,
});
const licenseReviewed = z.object({
  licenseId: objectIdSchema,
  exporterId: objectIdSchema,
  decision: z.enum(['APPROVED', 'REJECTED']),
  reviewedBy: objectIdSchema,
});
const supplyMutation = z.object({
  supplyId: objectIdSchema,
  representativeId: objectIdSchema,
  stationId: objectIdSchema,
  status: z.string(),
  quantityGrams: z.number().int(),
  expiresAt: isoDateSchema,
});
const supplyExpiring = z.object({
  supplyId: objectIdSchema,
  representativeId: objectIdSchema,
  stationId: objectIdSchema,
  expiresAt: isoDateSchema,
  remainingSeconds: z.number().int(),
  quantityGrams: z.number().int(),
  thresholdHours: z.number(),
});
const supplyExpired = z.object({
  supplyId: objectIdSchema,
  representativeId: objectIdSchema,
  stationId: objectIdSchema,
  expiresAt: isoDateSchema,
});
const offerMutation = z.object({
  offerId: objectIdSchema,
  exporterId: objectIdSchema,
  status: z.string(),
  quantityGrams: z.number().int(),
  availableUntil: isoDateSchema,
});
const offerExpiring = z.object({
  offerId: objectIdSchema,
  exporterId: objectIdSchema,
  quantityGrams: z.number().int(),
  availableUntil: isoDateSchema,
  remainingSeconds: z.number().int(),
});
const negotiationCreated = z.object({
  negotiationId: objectIdSchema,
  stage: transactionStageSchema,
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  actorId: objectIdSchema,
  resourceId: objectIdSchema,
  termsVersion: z.number().int(),
});
const offerProposed = z.object({
  negotiationId: objectIdSchema,
  stage: transactionStageSchema,
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  actorId: objectIdSchema,
  recipientId: objectIdSchema,
  termsVersion: z.number().int(),
  isCounterOffer: z.boolean(),
  quantityGrams: z.number().int(),
  pricePerKgMinor: moneyMinorSchema,
  currency: z.string(),
});
const termsAccepted = z.object({
  negotiationId: objectIdSchema,
  stage: transactionStageSchema,
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  acceptedBy: objectIdSchema,
  termsVersion: z.number().int(),
  orderId: objectIdSchema,
});
const negotiationDeclined = z.object({
  negotiationId: objectIdSchema,
  stage: transactionStageSchema,
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  actorId: objectIdSchema,
  reason: z.string(),
});
const negotiationWithdrawn = z.object({
  negotiationId: objectIdSchema,
  stage: transactionStageSchema,
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  actorId: objectIdSchema,
  reason: z.string(),
});
const negotiationExpired = z.object({
  negotiationId: objectIdSchema,
  stage: transactionStageSchema,
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  expiresAt: isoDateSchema,
});
const orderCreated = z.object({
  orderId: objectIdSchema,
  reference: z.string(),
  type: z.enum(['PURCHASE', 'SALE']),
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  amountMinor: moneyMinorSchema,
  currency: z.string(),
  status: orderStatusSchema,
  paymentRequired: z.boolean(),
  paymentPolicy: paymentPolicyViewSchema,
});
const orderStatusChanged = z.object({
  orderId: objectIdSchema,
  reference: z.string(),
  type: z.enum(['PURCHASE', 'SALE']),
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  from: z.string(),
  to: orderStatusSchema,
  actorId: objectIdSchema.nullable(),
  paymentStatus: z.string(),
});
const orderCompleted = z.object({
  orderId: objectIdSchema,
  reference: z.string(),
  type: z.enum(['PURCHASE', 'SALE']),
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  completedBy: objectIdSchema,
});
const orderCancelled = z.object({
  orderId: objectIdSchema,
  reference: z.string(),
  type: z.enum(['PURCHASE', 'SALE']),
  sellerId: objectIdSchema,
  buyerId: objectIdSchema,
  actorId: objectIdSchema,
  reason: z.string(),
});
const paymentIntentCreated = z.object({
  paymentId: objectIdSchema,
  reference: z.string(),
  orderId: objectIdSchema,
  stage: transactionStageSchema,
  payerId: objectIdSchema,
  payeeId: objectIdSchema,
  provider: paymentProviderSchema,
});
const paymentSucceeded = z.object({
  paymentId: objectIdSchema,
  reference: z.string(),
  orderId: objectIdSchema,
  stage: transactionStageSchema,
  payerId: objectIdSchema,
  payeeId: objectIdSchema,
  amountMinor: moneyMinorSchema,
  currency: z.string(),
  provider: paymentProviderSchema,
  providerReference: z.string(),
  paidAt: isoDateSchema.nullable(),
});
const paymentFailed = z.object({
  paymentId: objectIdSchema,
  reference: z.string(),
  orderId: objectIdSchema,
  stage: transactionStageSchema,
  payerId: objectIdSchema,
  provider: paymentProviderSchema,
  failureCode: z.string(),
});
const paymentRefunded = z.object({
  paymentId: objectIdSchema,
  reference: z.string(),
  orderId: objectIdSchema,
  stage: transactionStageSchema,
  payerId: objectIdSchema,
  amountMinor: moneyMinorSchema,
  currency: z.string(),
  provider: paymentProviderSchema,
  status: paymentIntentStatusSchema,
});

export const eventPayloadSchemas = {
  [EventType.USER_REGISTERED]: userRegistered,
  [EventType.USER_STATUS_CHANGED]: userStatusChanged,
  [EventType.LICENSE_SUBMITTED]: licenseSubmitted,
  [EventType.LICENSE_REVIEWED]: licenseReviewed,
  [EventType.SUPPLY_CREATED]: supplyMutation,
  [EventType.SUPPLY_UPDATED]: supplyMutation,
  [EventType.SUPPLY_PUBLISHED]: supplyMutation,
  [EventType.SUPPLY_WITHDRAWN]: supplyMutation,
  [EventType.SUPPLY_EXPIRING]: supplyExpiring,
  [EventType.SUPPLY_EXPIRED]: supplyExpired,
  [EventType.OFFER_CREATED]: offerMutation,
  [EventType.OFFER_UPDATED]: offerMutation,
  [EventType.OFFER_PUBLISHED]: offerMutation,
  [EventType.OFFER_WITHDRAWN]: offerMutation,
  [EventType.OFFER_EXPIRING]: offerExpiring,
  [EventType.OFFER_EXPIRED]: offerMutation,
  [EventType.NEGOTIATION_CREATED]: negotiationCreated,
  [EventType.OFFER_PROPOSED]: offerProposed,
  [EventType.TERMS_ACCEPTED]: termsAccepted,
  [EventType.NEGOTIATION_DECLINED]: negotiationDeclined,
  [EventType.NEGOTIATION_WITHDRAWN]: negotiationWithdrawn,
  [EventType.NEGOTIATION_EXPIRED]: negotiationExpired,
  [EventType.ORDER_CREATED]: orderCreated,
  [EventType.ORDER_STATUS_CHANGED]: orderStatusChanged,
  [EventType.ORDER_COMPLETED]: orderCompleted,
  [EventType.ORDER_CANCELLED]: orderCancelled,
  [EventType.PAYMENT_INTENT_CREATED]: paymentIntentCreated,
  [EventType.PAYMENT_SUCCEEDED]: paymentSucceeded,
  [EventType.PAYMENT_FAILED]: paymentFailed,
  [EventType.PAYMENT_REFUNDED]: paymentRefunded,
} as const;

export type EventPayloads = {
  [K in keyof typeof eventPayloadSchemas]: z.infer<(typeof eventPayloadSchemas)[K]>;
};

export interface DomainEvent<K extends EventType = EventType> {
  eventId: string;
  type: K;
  schemaVersion: 1;
  occurredAt: string;
  producer: string;
  aggregateType: string;
  aggregateId: string;
  correlationId: string;
  causationId: string | null;
  data: EventPayloads[K];
}

export const domainEventSchema = z.object({
  eventId: z.string().uuid(),
  type: eventTypeSchema,
  schemaVersion: z.literal(1),
  occurredAt: isoDateSchema,
  producer: z.string().min(1).max(80),
  aggregateType: z.string().min(1).max(80),
  aggregateId: z.string().min(1).max(128),
  correlationId: z.string().min(1).max(128),
  causationId: z.string().max(128).nullable(),
  data: z.unknown(),
});
export type UnknownDomainEvent = z.infer<typeof domainEventSchema>;

export function parseEventData<K extends EventType>(event: {
  type: K;
  data: unknown;
}): EventPayloads[K] {
  const schema = eventPayloadSchemas[event.type];
  return schema.parse(event.data) as EventPayloads[K];
}

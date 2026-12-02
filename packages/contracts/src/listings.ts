import { z } from 'zod';
import {
  currencySchema,
  isoDateSchema,
  moneyMinorSchema,
  objectIdSchema,
  paginationQuerySchema,
  quantityGramsSchema,
} from './common.js';

export const qualityAttributeValueSchema = z.union([
  z.string().trim().max(120),
  z.number().finite(),
  z.boolean(),
]);
export const qualityAttributesSchema = z
  .record(qualityAttributeValueSchema)
  .refine((v) => Object.keys(v).length <= 20, 'At most 20 quality attributes')
  .refine(
    (v) => Object.keys(v).every((k) => k.length >= 1 && k.length <= 60),
    'Invalid quality attribute name',
  );
export type QualityAttributes = z.infer<typeof qualityAttributesSchema>;

export const SupplyStatus = {
  DRAFT: 'DRAFT',
  ACTIVE: 'ACTIVE',
  PARTIALLY_RESERVED: 'PARTIALLY_RESERVED',
  SOLD_OUT: 'SOLD_OUT',
  SUSPENDED: 'SUSPENDED',
  CLOSED: 'CLOSED',
  WITHDRAWN: 'WITHDRAWN',
  EXPIRED: 'EXPIRED',
} as const;
export type SupplyStatus = (typeof SupplyStatus)[keyof typeof SupplyStatus];
export const supplyStatusSchema = z.enum([
  'DRAFT',
  'ACTIVE',
  'PARTIALLY_RESERVED',
  'SOLD_OUT',
  'SUSPENDED',
  'CLOSED',
  'WITHDRAWN',
  'EXPIRED',
]);

export const OfferStatus = {
  DRAFT: 'DRAFT',
  ACTIVE: 'ACTIVE',
  PARTIALLY_RESERVED: 'PARTIALLY_RESERVED',
  SOLD_OUT: 'SOLD_OUT',
  SUSPENDED: 'SUSPENDED',
  CLOSED: 'CLOSED',
  WITHDRAWN: 'WITHDRAWN',
  EXPIRED: 'EXPIRED',
} as const;
export type OfferStatus = (typeof OfferStatus)[keyof typeof OfferStatus];
export const offerStatusSchema = z.enum([
  'DRAFT',
  'ACTIVE',
  'PARTIALLY_RESERVED',
  'SOLD_OUT',
  'SUSPENDED',
  'CLOSED',
  'WITHDRAWN',
  'EXPIRED',
]);

export const createSupplySchema = z
  .object({
    stationId: objectIdSchema,
    quantityGrams: quantityGramsSchema.max(5_000_000),
    harvestAt: isoDateSchema,
    availableAt: isoDateSchema,
    quality: qualityAttributesSchema,
    notes: z.string().trim().max(2000).optional(),
  })
  .refine(
    (v) => new Date(v.availableAt).getTime() >= new Date(v.harvestAt).getTime() - 60_000,
    'Availability cannot precede harvest',
  );
export type CreateSupplyInput = z.infer<typeof createSupplySchema>;

export const updateSupplySchema = z
  .object({
    quantityGrams: quantityGramsSchema.max(5_000_000).optional(),
    harvestAt: isoDateSchema.optional(),
    availableAt: isoDateSchema.optional(),
    quality: qualityAttributesSchema.optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine(
    (v) => Object.values(v).some((val) => val !== undefined),
    'At least one field is required',
  );

export const supplyQuerySchema = paginationQuerySchema.extend({
  stationId: objectIdSchema.optional(),
  status: supplyStatusSchema.optional(),
  minQuantityGrams: z.coerce.number().int().positive().optional(),
  availableBy: isoDateSchema.optional(),
  q: z.string().trim().max(120).optional(),
  view: z.enum(['current', 'mine', 'all']).default('current'),
  sort: z.enum(['expiresAt', 'createdAt', 'quantityGrams']).default('expiresAt'),
  order: z.enum(['asc', 'desc']).default('asc'),
});
export type SupplyQuery = z.infer<typeof supplyQuerySchema>;

export const listingPhotoSchema = z.object({
  id: objectIdSchema,
  key: z.string(),
  url: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int().positive(),
  uploadedAt: isoDateSchema,
});
export type ListingPhoto = z.infer<typeof listingPhotoSchema>;

export const SupplyViewSchema = z.object({
  id: objectIdSchema,
  representativeId: objectIdSchema,
  stationId: objectIdSchema,
  stationName: z.string(),
  quantityGrams: z.number().int(),
  reservedGrams: z.number().int(),
  soldGrams: z.number().int(),
  remainingGrams: z.number().int(),
  harvestAt: isoDateSchema,
  availableAt: isoDateSchema,
  expiresAt: isoDateSchema,
  freshnessWindowHours: z.number().positive(),
  remainingSeconds: z.number().int(),
  isExpired: z.boolean(),
  quality: z.record(qualityAttributeValueSchema),
  notes: z.string().nullable(),
  photos: z.array(listingPhotoSchema),
  status: supplyStatusSchema,
  effectiveStatus: supplyStatusSchema,
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type SupplyView = z.infer<typeof SupplyViewSchema>;

export const createOfferSchema = z
  .object({
    sourcePurchaseOrderId: objectIdSchema,
    title: z.string().trim().min(2).max(160),
    description: z.string().trim().max(3000).optional(),
    quantityGrams: quantityGramsSchema.max(5_000_000),
    pricePerKgMinor: moneyMinorSchema,
    currency: currencySchema,
    quality: qualityAttributesSchema,
    availableUntil: isoDateSchema,
    collectionTerms: z.string().trim().max(1000).optional(),
    deliveryTerms: z.string().trim().max(1000).optional(),
  })
  .refine(
    (v) => new Date(v.availableUntil).getTime() > Date.now(),
    'Availability must be in the future',
  );
export type CreateOfferInput = z.infer<typeof createOfferSchema>;

export const updateOfferSchema = z
  .object({
    title: z.string().trim().min(2).max(160).optional(),
    description: z.string().trim().max(3000).nullable().optional(),
    pricePerKgMinor: moneyMinorSchema.optional(),
    availableUntil: isoDateSchema.optional(),
    collectionTerms: z.string().trim().max(1000).nullable().optional(),
    deliveryTerms: z.string().trim().max(1000).nullable().optional(),
  })
  .refine(
    (v) => Object.values(v).some((val) => val !== undefined),
    'At least one field is required',
  );

export const offerQuerySchema = paginationQuerySchema.extend({
  status: offerStatusSchema.optional(),
  currency: currencySchema.optional(),
  minQuantityGrams: z.coerce.number().int().positive().optional(),
  q: z.string().trim().max(120).optional(),
  view: z.enum(['current', 'mine', 'all']).default('current'),
  sort: z.enum(['availableUntil', 'createdAt', 'pricePerKgMinor']).default('availableUntil'),
  order: z.enum(['asc', 'desc']).default('asc'),
});
export type OfferQuery = z.infer<typeof offerQuerySchema>;

export const OfferViewSchema = z.object({
  id: objectIdSchema,
  exporterId: objectIdSchema,
  sourcePurchaseOrderId: objectIdSchema,
  title: z.string(),
  description: z.string().nullable(),
  quantityGrams: z.number().int(),
  reservedGrams: z.number().int(),
  soldGrams: z.number().int(),
  remainingGrams: z.number().int(),
  pricePerKgMinor: z.number().int(),
  currency: z.string(),
  quality: z.record(qualityAttributeValueSchema),
  availableUntil: isoDateSchema,
  remainingSeconds: z.number().int(),
  isExpired: z.boolean(),
  collectionTerms: z.string().nullable(),
  deliveryTerms: z.string().nullable(),
  photos: z.array(listingPhotoSchema),
  status: offerStatusSchema,
  effectiveStatus: offerStatusSchema,
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type OfferView = z.infer<typeof OfferViewSchema>;

export const reservationRequestSchema = z.object({
  resourceType: z.enum(['SUPPLY', 'OFFER']),
  resourceId: objectIdSchema,
  orderId: objectIdSchema,
  quantityGrams: quantityGramsSchema,
});
export const reservationResultSchema = z.object({
  reservationId: z.string(),
  resourceType: z.enum(['SUPPLY', 'OFFER']),
  resourceId: objectIdSchema,
  orderId: objectIdSchema,
  quantityGrams: z.number().int(),
  remainingGrams: z.number().int(),
  expiresAt: isoDateSchema,
});
export const releaseReservationSchema = z.object({
  reservationId: z.string().min(1),
  reason: z.string().trim().min(3).max(500),
});

export const expiryScanResultSchema = z.object({
  expiredSupplies: z.number().int(),
  expiredOffers: z.number().int(),
  alertsQueued: z.number().int(),
});

export const uploadLimitsSchema = z.object({
  maxBytes: z.number().int().positive(),
  allowedContentTypes: z.array(z.string()),
});
export type UploadLimits = z.infer<typeof uploadLimitsSchema>;

export const offerPurchaseValidationSchema = z.object({
  offerId: objectIdSchema,
  exporterId: objectIdSchema,
  quantityGrams: z.number().int().positive(),
});

export const OfferAllocationViewSchema = z.object({
  id: objectIdSchema,
  sourcePurchaseOrderId: objectIdSchema,
  exporterId: objectIdSchema,
  totalGrams: z.number().int().min(0),
  allocatedGrams: z.number().int().min(0),
  unallocatedGrams: z.number().int().min(0),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type OfferAllocationView = z.infer<typeof OfferAllocationViewSchema>;

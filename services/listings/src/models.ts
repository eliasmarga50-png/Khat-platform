import mongoose, { type Connection, type Model, type Types } from 'mongoose';
import type { OfferStatus, SupplyStatus } from '@khat/contracts';

export interface PhotoDocument {
  _id: Types.ObjectId;
  key: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string;
  uploadedAt: Date;
}

const photoSchema = new mongoose.Schema<PhotoDocument>(
  {
    key: { type: String, required: true, maxlength: 300 },
    contentType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    checksumSha256: { type: String, required: true },
    uploadedAt: { type: Date, required: true },
  },
  { _id: true },
);

export interface SupplyDocument {
  _id: Types.ObjectId;
  representativeId: Types.ObjectId;
  stationId: Types.ObjectId;
  stationName: string;
  quantityGrams: number;
  reservedGrams: number;
  soldGrams: number;
  harvestAt: Date;
  availableAt: Date;
  expiresAt: Date;
  quality: Record<string, string | number | boolean>;
  notes: string | null;
  photos: PhotoDocument[];
  status: SupplyStatus;
  expiryAlertsSent: number[];
  createdAt: Date;
  updatedAt: Date;
}

const supplySchema = new mongoose.Schema<SupplyDocument>(
  {
    representativeId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    stationId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    stationName: { type: String, required: true, maxlength: 160 },
    quantityGrams: { type: Number, required: true, min: 1 },
    reservedGrams: { type: Number, default: 0, min: 0 },
    soldGrams: { type: Number, default: 0, min: 0 },
    harvestAt: { type: Date, required: true },
    availableAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    quality: { type: mongoose.Schema.Types.Mixed, required: true },
    notes: { type: String, default: null, maxlength: 2000 },
    photos: { type: [photoSchema], default: [] },
    status: {
      type: String,
      enum: [
        'DRAFT',
        'ACTIVE',
        'PARTIALLY_RESERVED',
        'SOLD_OUT',
        'SUSPENDED',
        'CLOSED',
        'WITHDRAWN',
        'EXPIRED',
      ],
      default: 'DRAFT',
    },
    expiryAlertsSent: { type: [Number], default: [] },
  },
  { collection: 'supplies', timestamps: true },
);
supplySchema.index({ status: 1, expiresAt: 1, quantityGrams: 1 });
supplySchema.index({ stationId: 1, status: 1, expiresAt: 1 });
supplySchema.index({ representativeId: 1, createdAt: -1 });
supplySchema.index({ notes: 'text', stationName: 'text' });

export type SupplyModel = Model<SupplyDocument>;

export interface OfferDocument {
  _id: Types.ObjectId;
  exporterId: Types.ObjectId;
  sourcePurchaseOrderId: Types.ObjectId;
  title: string;
  description: string | null;
  quantityGrams: number;
  reservedGrams: number;
  soldGrams: number;
  pricePerKgMinor: number;
  currency: string;
  quality: Record<string, string | number | boolean>;
  availableUntil: Date;
  collectionTerms: string | null;
  deliveryTerms: string | null;
  photos: PhotoDocument[];
  status: OfferStatus;
  createdAt: Date;
  updatedAt: Date;
}
const offerSchema = new mongoose.Schema<OfferDocument>(
  {
    exporterId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    sourcePurchaseOrderId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    title: { type: String, required: true, maxlength: 160 },
    description: { type: String, default: null, maxlength: 3000 },
    quantityGrams: { type: Number, required: true, min: 1 },
    reservedGrams: { type: Number, default: 0, min: 0 },
    soldGrams: { type: Number, default: 0, min: 0 },
    pricePerKgMinor: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, minlength: 3, maxlength: 3 },
    quality: { type: mongoose.Schema.Types.Mixed, required: true },
    availableUntil: { type: Date, required: true },
    collectionTerms: { type: String, default: null, maxlength: 1000 },
    deliveryTerms: { type: String, default: null, maxlength: 1000 },
    photos: { type: [photoSchema], default: [] },
    status: {
      type: String,
      enum: [
        'DRAFT',
        'ACTIVE',
        'PARTIALLY_RESERVED',
        'SOLD_OUT',
        'SUSPENDED',
        'CLOSED',
        'WITHDRAWN',
        'EXPIRED',
      ],
      default: 'DRAFT',
    },
  },
  { collection: 'exporter_offers', timestamps: true },
);
offerSchema.index({ status: 1, availableUntil: 1, quantityGrams: 1 });
offerSchema.index({ exporterId: 1, createdAt: -1 });
offerSchema.index({ currency: 1, status: 1 });
offerSchema.index({ title: 'text', description: 'text' });

export type OfferModel = Model<OfferDocument>;

export interface ReservationDocument {
  _id: Types.ObjectId;
  orderId: Types.ObjectId;
  resourceType: 'SUPPLY' | 'OFFER';
  resourceId: Types.ObjectId;
  quantityGrams: number;
  status: 'ACTIVE' | 'RELEASED' | 'CONSUMED';
  expiresAt: Date;
  releasedAt: Date | null;
  consumedAt: Date | null;
  reason: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const reservationSchema = new mongoose.Schema<ReservationDocument>(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    resourceType: { type: String, enum: ['SUPPLY', 'OFFER'], required: true },
    resourceId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    quantityGrams: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['ACTIVE', 'RELEASED', 'CONSUMED'], default: 'ACTIVE' },
    expiresAt: { type: Date, required: true },
    releasedAt: { type: Date, default: null },
    consumedAt: { type: Date, default: null },
    reason: { type: String, default: null, maxlength: 500 },
  },
  { collection: 'reservations', timestamps: true },
);
reservationSchema.index({ resourceType: 1, resourceId: 1, status: 1 });
reservationSchema.index({ status: 1, expiresAt: 1 });

export type ReservationModel = Model<ReservationDocument>;

export interface OfferAllocationDocument {
  _id: Types.ObjectId;
  sourcePurchaseOrderId: Types.ObjectId;
  exporterId: Types.ObjectId;
  totalGrams: number;
  allocatedGrams: number;
  createdAt: Date;
  updatedAt: Date;
}
const offerAllocationSchema = new mongoose.Schema<OfferAllocationDocument>(
  {
    sourcePurchaseOrderId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    exporterId: { type: mongoose.Schema.Types.ObjectId, required: true },
    totalGrams: { type: Number, required: true, min: 0 },
    allocatedGrams: { type: Number, default: 0, min: 0 },
  },
  { collection: 'offer_allocations', timestamps: true },
);

export type OfferAllocationModel = Model<OfferAllocationDocument>;

export interface ListingModels {
  Supply: SupplyModel;
  Offer: OfferModel;
  Reservation: ReservationModel;
  OfferAllocation: OfferAllocationModel;
}

export function createListingModels(connection: Connection): ListingModels {
  return {
    Supply:
      (connection.models.Supply as SupplyModel) ??
      connection.model<SupplyDocument>('Supply', supplySchema),
    Offer:
      (connection.models.Offer as OfferModel) ??
      connection.model<OfferDocument>('Offer', offerSchema),
    Reservation:
      (connection.models.Reservation as ReservationModel) ??
      connection.model<ReservationDocument>('Reservation', reservationSchema),
    OfferAllocation:
      (connection.models.OfferAllocation as OfferAllocationModel) ??
      connection.model<OfferAllocationDocument>('OfferAllocation', offerAllocationSchema),
  };
}

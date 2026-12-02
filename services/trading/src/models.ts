import mongoose, { type Connection, type Model, type Types } from 'mongoose';
import type {
  NegotiationStatus,
  OrderPaymentStatus,
  OrderStatus,
  Role,
  TradeTerms,
  TransactionStage,
} from '@khat/contracts';

export interface NegotiationHistoryDocument {
  sequence: number;
  action: string;
  actorId: Types.ObjectId | null;
  actorRole: Role | null;
  termsVersion: number | null;
  terms: TradeTerms | null;
  message: string | null;
  occurredAt: Date;
  previousHash: string;
  hash: string;
}

const negotiationHistorySchema = new mongoose.Schema<NegotiationHistoryDocument>(
  {
    sequence: { type: Number, required: true },
    action: { type: String, required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, default: null },
    actorRole: { type: String, default: null },
    termsVersion: { type: Number, default: null },
    terms: { type: mongoose.Schema.Types.Mixed, default: null },
    message: { type: String, default: null, maxlength: 2000 },
    occurredAt: { type: Date, required: true },
    previousHash: { type: String, required: true },
    hash: { type: String, required: true },
  },
  { _id: false },
);

export interface NegotiationDocument {
  _id: Types.ObjectId;
  stage: TransactionStage;
  status: NegotiationStatus;
  sellerId: Types.ObjectId;
  buyerId: Types.ObjectId;
  createdBy: Types.ObjectId;
  listingId: Types.ObjectId | null;
  offerId: Types.ObjectId | null;
  currentTerms: TradeTerms;
  termsVersion: number;
  currentTurnUserId: Types.ObjectId | null;
  currentTermsProposedBy: Types.ObjectId;
  currentTermsProposedAt: Date;
  orderId: Types.ObjectId | null;
  expiresAt: Date;
  history: NegotiationHistoryDocument[];
  lastHash: string;
  createdAt: Date;
  updatedAt: Date;
}

const negotiationSchema = new mongoose.Schema<NegotiationDocument>(
  {
    stage: { type: String, enum: ['FARMER_TO_EXPORTER', 'EXPORTER_TO_BUYER'], required: true },
    status: {
      type: String,
      enum: ['OPEN', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'EXPIRED'],
      default: 'OPEN',
    },
    sellerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    buyerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, required: true },
    listingId: { type: mongoose.Schema.Types.ObjectId, default: null },
    offerId: { type: mongoose.Schema.Types.ObjectId, default: null },
    currentTerms: { type: mongoose.Schema.Types.Mixed, required: true },
    termsVersion: { type: Number, default: 1, min: 1 },
    currentTurnUserId: { type: mongoose.Schema.Types.ObjectId, default: null },
    currentTermsProposedBy: { type: mongoose.Schema.Types.ObjectId, required: true },
    currentTermsProposedAt: { type: Date, required: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, default: null },
    expiresAt: { type: Date, required: true },
    history: { type: [negotiationHistorySchema], default: [] },
    lastHash: { type: String, required: true },
  },
  { collection: 'negotiations', timestamps: true, optimisticConcurrency: true },
);
negotiationSchema.index({ status: 1, expiresAt: 1 });
negotiationSchema.index({ sellerId: 1, updatedAt: -1 });
negotiationSchema.index({ buyerId: 1, updatedAt: -1 });
negotiationSchema.index({ stage: 1, status: 1 });
negotiationSchema.index({ orderId: 1 }, { sparse: true });

export type NegotiationModel = Model<NegotiationDocument>;

export interface OrderAcceptanceDocument {
  userId: Types.ObjectId;
  role: Role;
  acceptedAt: Date;
  termsVersion: number;
  evidenceHash: string;
}
const acceptanceSchema = new mongoose.Schema<OrderAcceptanceDocument>(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    role: { type: String, required: true },
    acceptedAt: { type: Date, required: true },
    termsVersion: { type: Number, required: true },
    evidenceHash: { type: String, required: true },
  },
  { _id: false },
);

export interface OrderHistoryDocument {
  sequence: number;
  from: string | null;
  to: string;
  actorId: Types.ObjectId | null;
  reason: string | null;
  occurredAt: Date;
  previousHash: string;
  hash: string;
}
const orderHistorySchema = new mongoose.Schema<OrderHistoryDocument>(
  {
    sequence: { type: Number, required: true },
    from: { type: String, default: null },
    to: { type: String, required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, default: null },
    reason: { type: String, default: null, maxlength: 1000 },
    occurredAt: { type: Date, required: true },
    previousHash: { type: String, required: true },
    hash: { type: String, required: true },
  },
  { _id: false },
);

export interface OrderDocument {
  _id: Types.ObjectId;
  reference: string;
  type: 'PURCHASE' | 'SALE';
  negotiationId: Types.ObjectId;
  sellerId: Types.ObjectId;
  buyerId: Types.ObjectId;
  listingId: Types.ObjectId | null;
  offerId: Types.ObjectId | null;
  terms: TradeTerms;
  amountMinor: number;
  currency: string;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  paymentRequired: boolean;
  paymentIntentId: string | null;
  reservationId: string | null;
  acceptances: OrderAcceptanceDocument[];
  statusHistory: OrderHistoryDocument[];
  lastHash: string;
  createdAt: Date;
  updatedAt: Date;
}
const orderSchema = new mongoose.Schema<OrderDocument>(
  {
    reference: { type: String, required: true, unique: true },
    type: { type: String, enum: ['PURCHASE', 'SALE'], required: true },
    negotiationId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    sellerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    buyerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    listingId: { type: mongoose.Schema.Types.ObjectId, default: null },
    offerId: { type: mongoose.Schema.Types.ObjectId, default: null },
    terms: { type: mongoose.Schema.Types.Mixed, required: true },
    amountMinor: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, minlength: 3, maxlength: 3 },
    status: {
      type: String,
      enum: ['PENDING_PAYMENT', 'CONFIRMED', 'READY_FOR_HANDOVER', 'COMPLETED', 'CANCELLED'],
      default: 'PENDING_PAYMENT',
    },
    paymentStatus: {
      type: String,
      enum: ['NOT_REQUIRED', 'PENDING', 'PROCESSING', 'PAID', 'FAILED', 'REFUNDED'],
      default: 'NOT_REQUIRED',
    },
    paymentRequired: { type: Boolean, default: false },
    paymentIntentId: { type: String, default: null },
    reservationId: { type: String, default: null },
    acceptances: { type: [acceptanceSchema], default: [] },
    statusHistory: { type: [orderHistorySchema], default: [] },
    lastHash: { type: String, required: true },
  },
  { collection: 'orders', timestamps: true, optimisticConcurrency: true },
);
orderSchema.index({ buyerId: 1, status: 1, createdAt: -1 });
orderSchema.index({ sellerId: 1, status: 1, createdAt: -1 });
orderSchema.index({ paymentStatus: 1 });
orderSchema.index({ createdAt: -1 });

export type OrderModel = Model<OrderDocument>;

export interface ProcessedEventDocument {
  eventId: string;
  type: string;
  consumer: string;
  outcome: 'PROCESSED' | 'IGNORED';
  note: string | null;
  processedAt: Date;
}
const processedEventSchema = new mongoose.Schema<ProcessedEventDocument>(
  {
    eventId: { type: String, required: true },
    type: { type: String, required: true },
    consumer: { type: String, required: true },
    outcome: { type: String, enum: ['PROCESSED', 'IGNORED'], required: true },
    note: { type: String, default: null, maxlength: 1000 },
    processedAt: { type: Date, required: true },
  },
  { collection: 'processed_events' },
);
processedEventSchema.index({ consumer: 1, eventId: 1 }, { unique: true });
processedEventSchema.index({ processedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

export type ProcessedEventModel = Model<ProcessedEventDocument>;

export interface TradingModels {
  Negotiation: NegotiationModel;
  Order: OrderModel;
  ProcessedEvent: ProcessedEventModel;
}

export function createTradingModels(connection: Connection): TradingModels {
  return {
    Negotiation:
      (connection.models.Negotiation as NegotiationModel) ??
      connection.model<NegotiationDocument>('Negotiation', negotiationSchema),
    Order:
      (connection.models.Order as OrderModel) ??
      connection.model<OrderDocument>('Order', orderSchema),
    ProcessedEvent:
      (connection.models.ProcessedEvent as ProcessedEventModel) ??
      connection.model<ProcessedEventDocument>('ProcessedEvent', processedEventSchema),
  };
}

import mongoose, { type Connection, type Model, type Types } from 'mongoose';
import type { PaymentIntentStatus, PaymentProvider, TransactionStage } from '@khat/contracts';

export interface PaymentAttemptDocument {
  _id: Types.ObjectId;
  provider: PaymentProvider;
  status: 'INITIATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED';
  providerReference: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const attemptSchema = new mongoose.Schema<PaymentAttemptDocument>(
  {
    provider: { type: String, enum: ['CHAPA', 'TELEBIRR'], required: true },
    status: {
      type: String,
      enum: ['INITIATED', 'PENDING', 'SUCCEEDED', 'FAILED'],
      required: true,
    },
    providerReference: { type: String, default: null },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null, maxlength: 1000 },
  },
  { _id: true, timestamps: true },
);

export interface RefundDocument {
  _id: Types.ObjectId;
  amountMinor: number;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  reason: string;
  providerReference: string | null;
  requestedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const refundSchema = new mongoose.Schema<RefundDocument>(
  {
    amountMinor: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['PENDING', 'SUCCEEDED', 'FAILED'], required: true },
    reason: { type: String, required: true, maxlength: 1000 },
    providerReference: { type: String, default: null },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, required: true },
  },
  { _id: true, timestamps: true },
);

export interface PaymentFailureDocument {
  code: string;
  message: string;
  occurredAt: Date;
}

const failureSchema = new mongoose.Schema<PaymentFailureDocument>(
  {
    code: { type: String, required: true },
    message: { type: String, required: true, maxlength: 1000 },
    occurredAt: { type: Date, required: true },
  },
  { _id: false },
);

export interface PaymentIntentDocument {
  _id: Types.ObjectId;
  reference: string;
  stage: TransactionStage;
  orderId: Types.ObjectId;
  orderType: 'PURCHASE' | 'SALE';
  payerId: Types.ObjectId;
  payeeId: Types.ObjectId;
  amountMinor: number;
  currency: string;
  provider: PaymentProvider;
  description: string;
  status: PaymentIntentStatus;
  providerReference: string | null;
  checkoutUrl: string | null;
  failure: PaymentFailureDocument | null;
  attempts: PaymentAttemptDocument[];
  refunds: RefundDocument[];
  paidAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const paymentIntentSchema = new mongoose.Schema<PaymentIntentDocument>(
  {
    reference: { type: String, required: true, unique: true },
    stage: { type: String, enum: ['FARMER_TO_EXPORTER', 'EXPORTER_TO_BUYER'], required: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    orderType: { type: String, enum: ['PURCHASE', 'SALE'], required: true },
    payerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    payeeId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    amountMinor: { type: Number, required: true, min: 1 },
    currency: { type: String, required: true, minlength: 3, maxlength: 3 },
    provider: { type: String, enum: ['CHAPA', 'TELEBIRR'], required: true },
    description: { type: String, required: true, maxlength: 200 },
    status: {
      type: String,
      enum: [
        'CREATED',
        'PENDING',
        'PROCESSING',
        'SUCCEEDED',
        'FAILED',
        'CANCELLED',
        'REFUNDED',
        'PARTIALLY_REFUNDED',
      ],
      default: 'CREATED',
    },
    providerReference: { type: String, default: null },
    checkoutUrl: { type: String, default: null },
    failure: { type: failureSchema, default: null },
    attempts: { type: [attemptSchema], default: [] },
    refunds: { type: [refundSchema], default: [] },
    paidAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'payment_intents', timestamps: true },
);
paymentIntentSchema.index({ orderId: 1, status: 1 });
paymentIntentSchema.index({ provider: 1, providerReference: 1 }, { sparse: true });
paymentIntentSchema.index({ createdAt: -1 });

export type PaymentIntentModel = Model<PaymentIntentDocument>;

export interface WebhookEventDocument {
  _id: Types.ObjectId;
  provider: PaymentProvider;
  eventHash: string;
  reference: string | null;
  providerReference: string | null;
  verified: boolean;
  processedAt: Date;
}

const webhookEventSchema = new mongoose.Schema<WebhookEventDocument>(
  {
    provider: { type: String, enum: ['CHAPA', 'TELEBIRR'], required: true },
    eventHash: { type: String, required: true },
    reference: { type: String, default: null },
    providerReference: { type: String, default: null },
    verified: { type: Boolean, required: true },
    processedAt: { type: Date, required: true },
  },
  { collection: 'webhook_events', timestamps: true },
);
webhookEventSchema.index({ provider: 1, eventHash: 1 }, { unique: true });

export type WebhookEventModel = Model<WebhookEventDocument>;

export interface PaymentModels {
  PaymentIntent: PaymentIntentModel;
  WebhookEvent: WebhookEventModel;
}

export function createPaymentModels(connection: Connection): PaymentModels {
  return {
    PaymentIntent:
      (connection.models.PaymentIntent as PaymentIntentModel) ??
      connection.model<PaymentIntentDocument>('PaymentIntent', paymentIntentSchema),
    WebhookEvent:
      (connection.models.WebhookEvent as WebhookEventModel) ??
      connection.model<WebhookEventDocument>('WebhookEvent', webhookEventSchema),
  };
}

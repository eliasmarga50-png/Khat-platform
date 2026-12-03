import mongoose, { type Connection, type Model, type Types } from 'mongoose';
import type { NotificationChannel, NotificationType } from '@khat/contracts';

export interface NotificationDocument {
    _id: Types.ObjectId;
    userId: Types.ObjectId;
    type: NotificationType;
    title: string;
    body: string;
    link: string | null;
    readAt: Date | null;
    metadata: Record<string, string>;
    sourceEventId: string | null;
    createdAt: Date;
    updatedAt: Date;
}

const notificationSchema = new mongoose.Schema<NotificationDocument>(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        type: {
            type: String,
            enum: [
                'OFFER_RECEIVED',
                'COUNTER_OFFER_RECEIVED',
                'TERMS_ACCEPTED',
                'NEGOTIATION_DECLINED',
                'ORDER_CREATED',
                'ORDER_STATUS_CHANGED',
                'PAYMENT_REQUIRED',
                'PAYMENT_SUCCEEDED',
                'PAYMENT_FAILED',
                'LISTING_EXPIRING',
                'LISTING_EXPIRED',
                'EXPORTER_VERIFICATION',
                'ACCOUNT_STATUS_CHANGED',
            ],
            required: true,
        },
        title: { type: String, required: true, maxlength: 160 },
        body: { type: String, required: true, maxlength: 1000 },
        link: { type: String, default: null, maxlength: 500 },
        readAt: { type: Date, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        sourceEventId: { type: String, default: null },
    },
    { collection: 'notifications', timestamps: true },
);
notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, sourceEventId: 1 }, { unique: true, sparse: true });

export type NotificationModel = Model<NotificationDocument>;

export interface NotificationPreferenceDocument {
    _id: Types.ObjectId;
    userId: Types.ObjectId;
    emailEnabled: boolean;
    smsEnabled: boolean;
    inAppEnabled: boolean;
    listingExpiryAlerts: boolean;
    createdAt: Date;
    updatedAt: Date;
}

const preferenceSchema = new mongoose.Schema<NotificationPreferenceDocument>(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
        emailEnabled: { type: Boolean, default: true },
        smsEnabled: { type: Boolean, default: false },
        inAppEnabled: { type: Boolean, default: true },
        listingExpiryAlerts: { type: Boolean, default: true },
    },
    { collection: 'notification_preferences', timestamps: true },
);

export type NotificationPreferenceModel = Model<NotificationPreferenceDocument>;

export interface NotificationDeliveryDocument {
    _id: Types.ObjectId;
    notificationId: Types.ObjectId;
    userId: Types.ObjectId;
    channel: NotificationChannel;
    status: 'PENDING' | 'SENT' | 'FAILED' | 'DEAD_LETTER';
    attempts: number;
    maxAttempts: number;
    lastError: string | null;
    nextAttemptAt: Date | null;
    sentAt: Date | null;
    deadLetteredAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

const deliverySchema = new mongoose.Schema<NotificationDeliveryDocument>(
    {
        notificationId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        channel: { type: String, enum: ['IN_APP', 'EMAIL', 'SMS'], required: true },
        status: {
            type: String,
            enum: ['PENDING', 'SENT', 'FAILED', 'DEAD_LETTER'],
            default: 'PENDING',
        },
        attempts: { type: Number, default: 0, min: 0 },
        maxAttempts: { type: Number, default: 5, min: 1 },
        lastError: { type: String, default: null, maxlength: 1000 },
        nextAttemptAt: { type: Date, default: null },
        sentAt: { type: Date, default: null },
        deadLetteredAt: { type: Date, default: null },
    },
    { collection: 'notification_deliveries', timestamps: true },
);
deliverySchema.index({ notificationId: 1, channel: 1 }, { unique: true });
deliverySchema.index({ status: 1, nextAttemptAt: 1 });

export type NotificationDeliveryModel = Model<NotificationDeliveryDocument>;

export interface ProcessedEventDocument {
    eventId: string;
    type: string;
    consumer: string;
    outcome: 'PROCESSED' | 'IGNORED';
    processedAt: Date;
}

const processedEventSchema = new mongoose.Schema<ProcessedEventDocument>(
    {
        eventId: { type: String, required: true },
        type: { type: String, required: true },
        consumer: { type: String, required: true },
        outcome: { type: String, enum: ['PROCESSED', 'IGNORED'], required: true },
        processedAt: { type: Date, required: true },
    },
    { collection: 'processed_events' },
);
processedEventSchema.index({ consumer: 1, eventId: 1 }, { unique: true });
processedEventSchema.index({ processedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

export type ProcessedEventModel = Model<ProcessedEventDocument>;

export interface NotificationModels {
    Notification: NotificationModel;
    Preference: NotificationPreferenceModel;
    Delivery: NotificationDeliveryModel;
    ProcessedEvent: ProcessedEventModel;
}

export function createNotificationModels(connection: Connection): NotificationModels {
    return {
        Notification:
            (connection.models.Notification as NotificationModel) ??
            connection.model<NotificationDocument>('Notification', notificationSchema),
        Preference:
            (connection.models.NotificationPreference as NotificationPreferenceModel) ??
            connection.model<NotificationPreferenceDocument>('NotificationPreference', preferenceSchema),
        Delivery:
            (connection.models.NotificationDelivery as NotificationDeliveryModel) ??
            connection.model<NotificationDeliveryDocument>('NotificationDelivery', deliverySchema),
        ProcessedEvent:
            (connection.models.ProcessedEvent as ProcessedEventModel) ??
            connection.model<ProcessedEventDocument>('ProcessedEvent', processedEventSchema),
    };
}


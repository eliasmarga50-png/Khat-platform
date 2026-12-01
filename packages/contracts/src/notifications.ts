import { z } from 'zod';
import { isoDateSchema, objectIdSchema, paginationQuerySchema } from './common.js';

export const NotificationChannel = {
  IN_APP: 'IN_APP',
  EMAIL: 'EMAIL',
  SMS: 'SMS',
} as const;
export type NotificationChannel = (typeof NotificationChannel)[keyof typeof NotificationChannel];
export const notificationChannelSchema = z.enum(['IN_APP', 'EMAIL', 'SMS']);

export const NotificationType = {
  OFFER_RECEIVED: 'OFFER_RECEIVED',
  COUNTER_OFFER_RECEIVED: 'COUNTER_OFFER_RECEIVED',
  TERMS_ACCEPTED: 'TERMS_ACCEPTED',
  NEGOTIATION_DECLINED: 'NEGOTIATION_DECLINED',
  ORDER_CREATED: 'ORDER_CREATED',
  ORDER_STATUS_CHANGED: 'ORDER_STATUS_CHANGED',
  PAYMENT_REQUIRED: 'PAYMENT_REQUIRED',
  PAYMENT_SUCCEEDED: 'PAYMENT_SUCCEEDED',
  PAYMENT_FAILED: 'PAYMENT_FAILED',
  LISTING_EXPIRING: 'LISTING_EXPIRING',
  LISTING_EXPIRED: 'LISTING_EXPIRED',
  EXPORTER_VERIFICATION: 'EXPORTER_VERIFICATION',
  ACCOUNT_STATUS_CHANGED: 'ACCOUNT_STATUS_CHANGED',
} as const;
export type NotificationType = (typeof NotificationType)[keyof typeof NotificationType];
export const notificationTypeSchema = z.enum([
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
]);

export const NotificationViewSchema = z.object({
  id: objectIdSchema,
  type: notificationTypeSchema,
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
  readAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
  metadata: z.record(z.string()).optional(),
});
export type NotificationView = z.infer<typeof NotificationViewSchema>;

export const notificationQuerySchema = paginationQuerySchema.extend({
  unreadOnly: z.coerce.boolean().default(false),
});

export const notificationPreferenceSchema = z.object({
  emailEnabled: z.boolean(),
  smsEnabled: z.boolean(),
  inAppEnabled: z.boolean(),
  listingExpiryAlerts: z.boolean(),
});
export const updateNotificationPreferencesSchema = notificationPreferenceSchema.partial();
export type NotificationPreferences = z.infer<typeof notificationPreferenceSchema>;

export const notificationDeliveryViewSchema = z.object({
  id: objectIdSchema,
  notificationId: objectIdSchema,
  channel: notificationChannelSchema,
  status: z.enum(['PENDING', 'SENT', 'FAILED', 'DEAD_LETTER']),
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  sentAt: isoDateSchema.nullable(),
});

export const notificationEventDataSchema = z.object({
  recipientIds: z.array(objectIdSchema).min(1).max(50),
  type: notificationTypeSchema,
  title: z.string().max(160),
  body: z.string().max(1000),
  link: z.string().max(500).nullable().optional(),
  metadata: z.record(z.string().max(200)).optional(),
});

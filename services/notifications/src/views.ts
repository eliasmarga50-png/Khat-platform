import type {
    NotificationPreferences,
    NotificationView,
    notificationDeliveryViewSchema,
} from '@khat/contracts';
import type { z } from 'zod';
import type {
    NotificationDeliveryDocument,
    NotificationDocument,
    NotificationPreferenceDocument,
} from './models.js';

export type NotificationDeliveryView = z.infer<typeof notificationDeliveryViewSchema>;

export function notificationView(doc: NotificationDocument): NotificationView {
    return {
        id: doc._id.toString(),
        type: doc.type,
        title: doc.title,
        body: doc.body,
        link: doc.link,
        readAt: doc.readAt?.toISOString() ?? null,
        createdAt: doc.createdAt.toISOString(),
        ...(doc.metadata && Object.keys(doc.metadata).length > 0 ? { metadata: doc.metadata } : {}),
    };
}

export function preferencesView(
    doc: Pick<
        NotificationPreferenceDocument,
        'emailEnabled' | 'smsEnabled' | 'inAppEnabled' | 'listingExpiryAlerts'
    > | null,
): NotificationPreferences {
    return {
        emailEnabled: doc?.emailEnabled ?? true,
        smsEnabled: doc?.smsEnabled ?? false,
        inAppEnabled: doc?.inAppEnabled ?? true,
        listingExpiryAlerts: doc?.listingExpiryAlerts ?? true,
    };
}

export function deliveryView(doc: NotificationDeliveryDocument): NotificationDeliveryView {
    return {
        id: doc._id.toString(),
        notificationId: doc.notificationId.toString(),
        channel: doc.channel,
        status: doc.status,
        attempts: doc.attempts,
        lastError: doc.lastError,
        sentAt: doc.sentAt?.toISOString() ?? null,
    };
}

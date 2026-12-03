import type { Logger } from 'pino';
import mongoose from 'mongoose';
import {
  EventType,
  InternalUserContextSchema,
  expiryScanResultSchema,
  type NotificationChannel,
  type NotificationType,
  type UnknownDomainEvent,
} from '@khat/contracts';
import { appendAudit, type BaseEnv, type ServiceClient } from '@khat/platform';
import type { EmailAdapter, SmsAdapter } from './channels.js';
import type { NotificationsEnv } from './config.js';
import type { NotificationsDb } from './db.js';
import type { NotificationDeliveryDocument, NotificationDocument } from './models.js';
import { preferencesView } from './views.js';

export interface NotificationRuntime {
  env: BaseEnv & NotificationsEnv;
  logger: Logger;
  db: NotificationsDb;
  identity: ServiceClient;
  listings: ServiceClient;
  trading: ServiceClient;
  email: EmailAdapter;
  sms: SmsAdapter;
  enqueueDelivery?: (deliveryId: string) => Promise<void>;
  publishDeadLetter?: (delivery: NotificationDeliveryDocument, reason: string) => Promise<void>;
}

export interface PlannedNotification {
  recipientId: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string | null;
  metadata?: Record<string, string>;
  isExpiryAlert?: boolean;
}

export function mapEventToNotifications(event: UnknownDomainEvent): PlannedNotification[] {
  const data = event.data as Record<string, unknown>;
  switch (event.type) {
    case EventType.NEGOTIATION_CREATED:
      return [
        {
          recipientId: String(data.sellerId),
          type: 'OFFER_RECEIVED',
          title: 'New trade offer received',
          body: 'A counterparty has submitted an initial offer on your listing.',
          link: `/negotiations/${String(data.negotiationId)}`,
          metadata: {
            negotiationId: String(data.negotiationId),
            stage: String(data.stage),
          },
        },
      ];
    case EventType.OFFER_PROPOSED:
      return [
        {
          recipientId: String(data.recipientId),
          type: 'COUNTER_OFFER_RECEIVED',
          title: 'New counteroffer received',
          body: `Updated terms (v${String(data.termsVersion)}) have been proposed for your review.`,
          link: `/negotiations/${String(data.negotiationId)}`,
          metadata: {
            negotiationId: String(data.negotiationId),
            termsVersion: String(data.termsVersion),
          },
        },
      ];
    case EventType.TERMS_ACCEPTED: {
      const acceptedBy = String(data.acceptedBy);
      const sellerId = String(data.sellerId);
      const buyerId = String(data.buyerId);
      const counterparty = acceptedBy === sellerId ? buyerId : sellerId;
      return [
        {
          recipientId: counterparty,
          type: 'TERMS_ACCEPTED',
          title: 'Trade terms accepted',
          body: 'Your trade terms were accepted and an order has been created.',
          link: `/orders/${String(data.orderId)}`,
          metadata: {
            negotiationId: String(data.negotiationId),
            orderId: String(data.orderId),
          },
        },
      ];
    }
    case EventType.NEGOTIATION_DECLINED: {
      const actorId = String(data.actorId);
      const sellerId = String(data.sellerId);
      const buyerId = String(data.buyerId);
      const counterparty = actorId === sellerId ? buyerId : sellerId;
      return [
        {
          recipientId: counterparty,
          type: 'NEGOTIATION_DECLINED',
          title: 'Negotiation declined',
          body: `The negotiation was declined: ${String(data.reason ?? 'No reason provided')}.`,
          link: `/negotiations/${String(data.negotiationId)}`,
          metadata: { negotiationId: String(data.negotiationId) },
        },
      ];
    }
    case EventType.ORDER_CREATED: {
      const notifications: PlannedNotification[] = [
        {
          recipientId: String(data.sellerId),
          type: 'ORDER_CREATED',
          title: `New order ${String(data.reference)}`,
          body: 'An agreed trade order has been created.',
          link: `/orders/${String(data.orderId)}`,
          metadata: { orderId: String(data.orderId), reference: String(data.reference) },
        },
      ];
      if (data.paymentRequired) {
        notifications.push({
          recipientId: String(data.buyerId),
          type: 'PAYMENT_REQUIRED',
          title: `Payment required for ${String(data.reference)}`,
          body: `Please complete payment (${String(data.amountMinor)} ${String(data.currency)}) to confirm your order.`,
          link: `/orders/${String(data.orderId)}`,
          metadata: { orderId: String(data.orderId), reference: String(data.reference) },
        });
      } else {
        notifications.push({
          recipientId: String(data.buyerId),
          type: 'ORDER_CREATED',
          title: `Order confirmed ${String(data.reference)}`,
          body: 'Your trade order has been created and confirmed.',
          link: `/orders/${String(data.orderId)}`,
          metadata: { orderId: String(data.orderId), reference: String(data.reference) },
        });
      }
      return notifications;
    }
    case EventType.ORDER_STATUS_CHANGED: {
      const to = String(data.to);
      const ref = String(data.reference);
      const link = `/orders/${String(data.orderId)}`;
      const metadata = { orderId: String(data.orderId), status: to };
      return [
        {
          recipientId: String(data.sellerId),
          type: 'ORDER_STATUS_CHANGED',
          title: `Order ${ref} is now ${to}`,
          body: `Order status changed from ${String(data.from)} to ${to}.`,
          link,
          metadata,
        },
        {
          recipientId: String(data.buyerId),
          type: 'ORDER_STATUS_CHANGED',
          title: `Order ${ref} is now ${to}`,
          body: `Order status changed from ${String(data.from)} to ${to}.`,
          link,
          metadata,
        },
      ];
    }
    case EventType.PAYMENT_SUCCEEDED:
      return [
        {
          recipientId: String(data.payerId),
          type: 'PAYMENT_SUCCEEDED',
          title: `Payment succeeded (${String(data.reference)})`,
          body: 'Your payment has been confirmed.',
          link: `/orders/${String(data.orderId)}`,
          metadata: { paymentId: String(data.paymentId), orderId: String(data.orderId) },
        },
        {
          recipientId: String(data.payeeId),
          type: 'PAYMENT_SUCCEEDED',
          title: `Payment received (${String(data.reference)})`,
          body: 'Buyer payment has been confirmed for your order.',
          link: `/orders/${String(data.orderId)}`,
          metadata: { paymentId: String(data.paymentId), orderId: String(data.orderId) },
        },
      ];
    case EventType.PAYMENT_FAILED:
      return [
        {
          recipientId: String(data.payerId),
          type: 'PAYMENT_FAILED',
          title: `Payment failed (${String(data.reference)})`,
          body: `Payment attempt failed (${String(data.failureCode)}). You can retry payment.`,
          link: `/orders/${String(data.orderId)}`,
          metadata: { paymentId: String(data.paymentId), orderId: String(data.orderId) },
        },
      ];
    case EventType.LICENSE_REVIEWED: {
      const decision = String(data.decision);
      return [
        {
          recipientId: String(data.exporterId),
          type: 'EXPORTER_VERIFICATION',
          title: `Exporter license ${decision.toLowerCase()}`,
          body:
            decision === 'APPROVED'
              ? 'Your export license has been approved. You can now publish export offers.'
              : 'Your export license submission was rejected. Review the feedback and resubmit.',
          link: '/exporter-licenses',
          metadata: { licenseId: String(data.licenseId), decision },
        },
      ];
    }
    case EventType.USER_STATUS_CHANGED:
      return [
        {
          recipientId: String(data.userId),
          type: 'ACCOUNT_STATUS_CHANGED',
          title: `Account status updated to ${String(data.status)}`,
          body: `Your account status changed: ${String(data.reason ?? '')}`,
          link: '/profile',
          metadata: { status: String(data.status) },
        },
      ];
    case EventType.SUPPLY_EXPIRING: {
      const hours = Number(data.thresholdHours ?? 0);
      return [
        {
          recipientId: String(data.representativeId),
          type: 'LISTING_EXPIRING',
          title: `Supply listing expiring within ${hours}h`,
          body: `Your khat supply listing has ${String(data.quantityGrams)}g remaining and will expire soon.`,
          link: `/supplies/${String(data.supplyId)}`,
          metadata: { supplyId: String(data.supplyId), thresholdHours: String(hours) },
          isExpiryAlert: true,
        },
      ];
    }
    case EventType.SUPPLY_EXPIRED:
      return [
        {
          recipientId: String(data.representativeId),
          type: 'LISTING_EXPIRED',
          title: 'Supply listing expired',
          body: 'Your khat supply listing reached its freshness expiry and is no longer available.',
          link: `/supplies/${String(data.supplyId)}`,
          metadata: { supplyId: String(data.supplyId) },
          isExpiryAlert: true,
        },
      ];
    case EventType.OFFER_EXPIRED:
      return [
        {
          recipientId: String(data.exporterId),
          type: 'LISTING_EXPIRED',
          title: 'Export offer expired',
          body: 'Your export offer reached its availability window and has expired.',
          link: `/offers/${String(data.offerId)}`,
          metadata: { offerId: String(data.offerId) },
          isExpiryAlert: true,
        },
      ];
    default:
      return [];
  }
}

export async function handleDomainEvent(
  runtime: NotificationRuntime,
  event: UnknownDomainEvent,
): Promise<{ duplicate: boolean; created: number; deliveriesQueued: number }> {
  // Duplicate event protection
  try {
    await runtime.db.models.ProcessedEvent.create({
      eventId: event.eventId,
      type: event.type,
      consumer: 'notifications',
      outcome: 'PROCESSED',
      processedAt: new Date(),
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      return { duplicate: true, created: 0, deliveriesQueued: 0 };
    }
    throw error;
  }

  const planned = mapEventToNotifications(event);
  if (planned.length === 0) {
    return { duplicate: false, created: 0, deliveriesQueued: 0 };
  }

  let created = 0;
  let deliveriesQueued = 0;

  for (const item of planned) {
    if (!mongoose.isValidObjectId(item.recipientId)) continue;
    const prefDoc = await runtime.db.models.Preference.findOne({ userId: item.recipientId }).lean();
    const prefs = preferencesView(prefDoc);
    if (item.isExpiryAlert && !prefs.listingExpiryAlerts) {
      continue;
    }

    let notification: NotificationDocument | null = null;
    try {
      notification = await runtime.db.models.Notification.create({
        userId: item.recipientId,
        type: item.type,
        title: item.title.slice(0, 160),
        body: item.body.slice(0, 1000),
        link: item.link,
        metadata: item.metadata ?? {},
        sourceEventId: event.eventId,
      });
      created += 1;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) continue;
      throw error;
    }

    const channels: NotificationChannel[] = [];
    if (prefs.inAppEnabled) channels.push('IN_APP');
    if (prefs.emailEnabled) channels.push('EMAIL');
    if (prefs.smsEnabled) channels.push('SMS');

    for (const channel of channels) {
      if (channel === 'IN_APP') {
        await runtime.db.models.Delivery.create({
          notificationId: notification._id,
          userId: notification.userId,
          channel: 'IN_APP',
          status: 'SENT',
          attempts: 1,
          maxAttempts: 1,
          sentAt: new Date(),
        });
        continue;
      }

      const delivery = await runtime.db.models.Delivery.create({
        notificationId: notification._id,
        userId: notification.userId,
        channel,
        status: 'PENDING',
        attempts: 0,
        maxAttempts: runtime.env.DELIVERY_MAX_ATTEMPTS,
      });
      deliveriesQueued += 1;
      if (runtime.enqueueDelivery) {
        await runtime.enqueueDelivery(delivery._id.toString());
      } else {
        await deliverNotificationJob(runtime, delivery._id.toString()).catch((err) => {
          runtime.logger.warn(
            { err, deliveryId: delivery._id.toString(), channel },
            'inline notification delivery attempt failed',
          );
        });
      }
    }
  }

  return { duplicate: false, created, deliveriesQueued };
}

export async function deliverNotificationJob(
  runtime: NotificationRuntime,
  deliveryId: string,
): Promise<void> {
  const delivery = await runtime.db.models.Delivery.findById(deliveryId);
  if (!delivery || delivery.status === 'SENT' || delivery.status === 'DEAD_LETTER') {
    return;
  }
  const notification = await runtime.db.models.Notification.findById(delivery.notificationId).lean();
  if (!notification) {
    delivery.status = 'DEAD_LETTER';
    delivery.lastError = 'Parent notification not found';
    delivery.deadLetteredAt = new Date();
    await delivery.save();
    return;
  }

  const attemptNumber = delivery.attempts + 1;
  try {
    const user = await runtime.identity.request({
      baseUrl: runtime.env.IDENTITY_SERVICE_URL,
      method: 'GET',
      path: `/internal/users/${delivery.userId.toString()}/context`,
      schema: InternalUserContextSchema,
    });

    if (delivery.channel === 'EMAIL') {
      await runtime.email.send({
        to: user.email,
        subject: notification.title,
        text: notification.body,
      });
    } else if (delivery.channel === 'SMS') {
      await runtime.sms.send({
        to: user.email,
        message: `${notification.title}: ${notification.body}`,
      });
    }

    delivery.attempts = attemptNumber;
    delivery.status = 'SENT';
    delivery.sentAt = new Date();
    delivery.lastError = null;
    delivery.nextAttemptAt = null;
    await delivery.save();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Delivery failed';
    delivery.attempts = attemptNumber;
    delivery.lastError = message.slice(0, 1000);

    if (attemptNumber >= delivery.maxAttempts) {
      delivery.status = 'DEAD_LETTER';
      delivery.deadLetteredAt = new Date();
      delivery.nextAttemptAt = null;
      await delivery.save();
      await appendAudit(
        runtime.db.audit,
        {
          actorId: null,
          actorType: 'SYSTEM',
          action: 'NOTIFICATION_DELIVERY_DEAD_LETTERED',
          resourceType: 'NotificationDelivery',
          resourceId: delivery._id.toString(),
          after: { channel: delivery.channel, attempts: attemptNumber, lastError: delivery.lastError },
        },
        null,
      );
      if (runtime.publishDeadLetter) {
        await runtime.publishDeadLetter(delivery, delivery.lastError);
      }
      return;
    }

    const backoffMs = runtime.env.DELIVERY_BACKOFF_MS * Math.pow(2, attemptNumber - 1);
    delivery.status = 'FAILED';
    delivery.nextAttemptAt = new Date(Date.now() + backoffMs);
    await delivery.save();
    throw error;
  }
}

export async function runScheduledExpiryScan(runtime: NotificationRuntime): Promise<{
  expiredSupplies: number;
  expiredOffers: number;
  alertsQueued: number;
  expiredNegotiations: number;
}> {
  const listingsResult = await runtime.listings.request({
    baseUrl: runtime.env.LISTINGS_SERVICE_URL,
    method: 'POST',
    path: '/internal/jobs/expire',
    schema: expiryScanResultSchema,
  });

  let expiredNegotiations = 0;
  try {
    const tradingResult = await runtime.trading.request<{ expired: number }>({
      baseUrl: runtime.env.TRADING_SERVICE_URL,
      method: 'POST',
      path: '/internal/jobs/expire-negotiations',
    });
    expiredNegotiations = tradingResult.expired ?? 0;
  } catch (error) {
    runtime.logger.error({ err: error }, 'scheduled negotiation expiry scan failed');
  }

  return {
    ...listingsResult,
    expiredNegotiations,
  };
}

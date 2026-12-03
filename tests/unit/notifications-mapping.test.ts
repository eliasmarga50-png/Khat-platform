import mongoose from 'mongoose';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { EventType } from '../../packages/contracts/src/index.js';
import { createDomainEvent } from '../../packages/platform/src/index.js';
import { createEmailAdapter, createSmsAdapter } from '../../services/notifications/src/channels.js';
import type { NotificationsEnv } from '../../services/notifications/src/config.js';
import { mapEventToNotifications } from '../../services/notifications/src/processor.js';

function oid() {
  return new mongoose.Types.ObjectId().toString();
}

describe('Notifications Event Mapping & Channel Adapters', () => {
  it('maps offers, counteroffers, accepted orders, payments, verification, and expiry events', () => {
    const sellerId = oid();
    const buyerId = oid();
    const negId = oid();
    const orderId = oid();
    const paymentId = oid();
    const exporterId = oid();
    const repId = oid();
    const supplyId = oid();
    const licenseId = oid();

    const offerEvt = createDomainEvent({
      type: EventType.NEGOTIATION_CREATED,
      producer: 'trading',
      aggregateType: 'Negotiation',
      aggregateId: negId,
      correlationId: 'c1',
      data: {
        negotiationId: negId,
        stage: 'FARMER_TO_EXPORTER',
        sellerId,
        buyerId,
        actorId: buyerId,
        resourceId: supplyId,
        termsVersion: 1,
      },
    });
    expect(mapEventToNotifications(offerEvt)).toMatchObject([
      { recipientId: sellerId, type: 'OFFER_RECEIVED' },
    ]);

    const counterEvt = createDomainEvent({
      type: EventType.OFFER_PROPOSED,
      producer: 'trading',
      aggregateType: 'Negotiation',
      aggregateId: negId,
      correlationId: 'c2',
      data: {
        negotiationId: negId,
        stage: 'FARMER_TO_EXPORTER',
        sellerId,
        buyerId,
        actorId: sellerId,
        recipientId: buyerId,
        termsVersion: 2,
        isCounterOffer: true,
        quantityGrams: 1000,
        pricePerKgMinor: 2000,
        currency: 'ETB',
      },
    });
    expect(mapEventToNotifications(counterEvt)).toMatchObject([
      { recipientId: buyerId, type: 'COUNTER_OFFER_RECEIVED' },
    ]);

    const orderEvt = createDomainEvent({
      type: EventType.ORDER_CREATED,
      producer: 'trading',
      aggregateType: 'Order',
      aggregateId: orderId,
      correlationId: 'c3',
      data: {
        orderId,
        reference: 'KT-S-20261203-1122',
        type: 'SALE',
        sellerId,
        buyerId,
        amountMinor: 5000,
        currency: 'USD',
        status: 'PENDING_PAYMENT',
        paymentRequired: true,
        paymentPolicy: {
          stage: 'EXPORTER_TO_BUYER',
          required: true,
          payerRole: 'BUYER',
          payeeRole: 'EXPORTER',
          allowedProviders: ['CHAPA'],
          currencies: ['USD'],
        },
      },
    });
    expect(mapEventToNotifications(orderEvt)).toMatchObject([
      { recipientId: sellerId, type: 'ORDER_CREATED' },
      { recipientId: buyerId, type: 'PAYMENT_REQUIRED' },
    ]);

    const payOkEvt = createDomainEvent({
      type: EventType.PAYMENT_SUCCEEDED,
      producer: 'payments',
      aggregateType: 'PaymentIntent',
      aggregateId: paymentId,
      correlationId: 'c4',
      data: {
        paymentId,
        reference: 'PAY-CHP-1',
        orderId,
        stage: 'EXPORTER_TO_BUYER',
        payerId: buyerId,
        payeeId: sellerId,
        amountMinor: 5000,
        currency: 'ETB',
        provider: 'CHAPA',
        providerReference: 'chapa-1',
        paidAt: new Date().toISOString(),
      },
    });
    expect(mapEventToNotifications(payOkEvt)).toMatchObject([
      { recipientId: buyerId, type: 'PAYMENT_SUCCEEDED' },
      { recipientId: sellerId, type: 'PAYMENT_SUCCEEDED' },
    ]);

    const licenseEvt = createDomainEvent({
      type: EventType.LICENSE_REVIEWED,
      producer: 'identity',
      aggregateType: 'ExporterLicense',
      aggregateId: licenseId,
      correlationId: 'c5',
      data: {
        licenseId,
        exporterId,
        decision: 'APPROVED',
        reviewedBy: oid(),
      },
    });
    expect(mapEventToNotifications(licenseEvt)).toMatchObject([
      { recipientId: exporterId, type: 'EXPORTER_VERIFICATION' },
    ]);

    const expiringEvt = createDomainEvent({
      type: EventType.SUPPLY_EXPIRING,
      producer: 'listings',
      aggregateType: 'Supply',
      aggregateId: supplyId,
      correlationId: 'c6',
      data: {
        supplyId,
        representativeId: repId,
        stationId: oid(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        remainingSeconds: 3600,
        quantityGrams: 15_000,
        thresholdHours: 6,
      },
    });
    expect(mapEventToNotifications(expiringEvt)).toMatchObject([
      { recipientId: repId, type: 'LISTING_EXPIRING', isExpiryAlert: true },
    ]);
  });

  it('dispatches email and SMS via log driver without external network calls', async () => {
    const logger = pino({ level: 'silent' });
    const env = {
      EMAIL_DRIVER: 'log',
      EMAIL_FROM: 'noreply@khat.test',
      SMS_DRIVER: 'log',
      SMS_SENDER_ID: 'KhatTrade',
    } as NotificationsEnv;

    const email = createEmailAdapter(env, logger);
    const sms = createSmsAdapter(env, logger);
    await expect(
      email.send({ to: 'user@khat.test', subject: 'Hello', text: 'Body' }),
    ).resolves.toBeUndefined();
    await expect(sms.send({ to: '+251911223344', message: 'Alert' })).resolves.toBeUndefined();
  });
});

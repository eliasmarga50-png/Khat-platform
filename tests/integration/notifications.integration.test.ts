import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EventType } from '../../packages/contracts/src/index.js';
import {
  createDomainEvent,
  signAccessToken,
  signInternalHeaders,
  type BaseEnv,
} from '../../packages/platform/src/index.js';
import type { NotificationsEnv } from '../../services/notifications/src/config.js';
import {
  buildNotificationsService,
  type NotificationsService,
} from '../../services/notifications/src/build.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const INTERNAL_SECRET = 'test-internal-hmac-secret-at-least-32-chars';

describe('Notifications Service Integration (In-App, Preferences, Deduplication, Retries & DLQ)', () => {
  let mongod: MongoMemoryServer;
  let mockServer: http.Server;
  let service: NotificationsService;
  const sentEmails: Array<{ to: string; subject: string }> = [];
  let shouldFailEmail = false;
  let expiryCalls = 0;

  const userId = new mongoose.Types.ObjectId().toString();
  const sellerId = new mongoose.Types.ObjectId().toString();

  function tokenFor(sub: string, role: 'FARMER_REP' | 'EXPORTER' | 'BUYER' | 'ADMIN' = 'EXPORTER') {
    return signAccessToken(
      { sub, role, stationIds: [], tokenVersion: 0 },
      { privateKey, publicKey, issuer: 'khat-trade', audience: 'khat-api', accessTtlSeconds: 600 },
    ).token;
  }

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    mockServer = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url?.startsWith('/internal/users/') && req.url.endsWith('/context')) {
        res.end(
          JSON.stringify({
            userId,
            role: 'EXPORTER',
            status: 'ACTIVE',
            fullName: 'Test User',
            email: 'user@khat.test',
            stationIds: [],
            stations: [],
            exporterVerificationStatus: 'APPROVED',
            activeLicenseExpiresAt: null,
          }),
        );
        return;
      }
      if (req.url === '/internal/jobs/expire' && req.method === 'POST') {
        expiryCalls += 1;
        res.end(JSON.stringify({ expiredSupplies: 2, expiredOffers: 1, alertsQueued: 3 }));
        return;
      }
      if (req.url === '/internal/jobs/expire-negotiations' && req.method === 'POST') {
        expiryCalls += 1;
        res.end(JSON.stringify({ expired: 1 }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address() as { port: number };
    const mockUrl = `http://127.0.0.1:${addr.port}`;

    const env: BaseEnv & NotificationsEnv = {
      NODE_ENV: 'test',
      SERVICE_NAME: 'notifications',
      PORT: 4005,
      LOG_LEVEL: 'error',
      MONGODB_URI: mongod.getUri(),
      MONGODB_DB: 'khat_notifications_test',
      MONGODB_TRANSACTIONS: false,
      JWT_PUBLIC_KEY: publicKey,
      JWT_ISSUER: 'khat-trade',
      JWT_AUDIENCE: 'khat-api',
      JWT_ACCESS_TTL_SECONDS: 600,
      REFRESH_TOKEN_TTL_DAYS: 14,
      INTERNAL_HMAC_SECRET: INTERNAL_SECRET,
      TRUST_PROXY: 'loopback',
      CORS_ORIGINS: 'http://localhost:5173',
      WEB_APP_URL: 'http://localhost:5173',
      PUBLIC_API_URL: 'http://localhost:4000',
      SERVICE_REQUEST_TIMEOUT_MS: 5000,
      SERVICE_MAX_RETRIES: 0,
      STRICT_STARTUP: true,
      IDENTITY_SERVICE_URL: mockUrl,
      LISTINGS_SERVICE_URL: mockUrl,
      TRADING_SERVICE_URL: mockUrl,
      EMAIL_DRIVER: 'log',
      EMAIL_FROM: 'noreply@khat.test',
      SMS_DRIVER: 'log',
      SMS_SENDER_ID: 'KhatTrade',
      DELIVERY_MAX_ATTEMPTS: 2,
      DELIVERY_BACKOFF_MS: 100,
      EXPIRY_SCAN_INTERVAL_MS: 60_000,
      ENABLE_BACKGROUND_WORKERS: false,
    };

    service = await buildNotificationsService({
      env,
      email: {
        async send(input) {
          if (shouldFailEmail) throw new Error('SMTP connection timeout');
          sentEmails.push({ to: input.to, subject: input.subject });
        },
      },
    });
  });

  afterAll(async () => {
    await service?.close();
    await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
    await mongod?.stop();
  });

  beforeEach(async () => {
    sentEmails.length = 0;
    shouldFailEmail = false;
    expiryCalls = 0;
    await Promise.all([
      service.db.models.Notification.deleteMany({}),
      service.db.models.Preference.deleteMany({}),
      service.db.models.Delivery.deleteMany({}),
      service.db.models.ProcessedEvent.deleteMany({}),
      service.db.audit.deleteMany({}),
    ]);
  });

  it('processes domain events, deduplicates repeats, tracks deliveries, and marks read', async () => {
    const userToken = tokenFor(userId);
    const event = createDomainEvent({
      type: EventType.OFFER_PROPOSED,
      producer: 'trading',
      aggregateType: 'Negotiation',
      aggregateId: new mongoose.Types.ObjectId().toString(),
      correlationId: 'notif-test-1',
      data: {
        negotiationId: new mongoose.Types.ObjectId().toString(),
        stage: 'FARMER_TO_EXPORTER',
        sellerId,
        buyerId: userId,
        actorId: sellerId,
        recipientId: userId,
        termsVersion: 2,
        isCounterOffer: true,
        quantityGrams: 5000,
        pricePerKgMinor: 3000,
        currency: 'ETB',
      },
    });

    const procHeaders = signInternalHeaders({
      method: 'POST',
      path: '/internal/events/process',
      service: 'relay',
      secret: INTERNAL_SECRET,
      correlationId: 'notif-test-1',
    });
    const first = await request(service.app)
      .post('/internal/events/process')
      .set(procHeaders)
      .send(event);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ duplicate: false, created: 1, deliveriesQueued: 1 });
    expect(sentEmails).toHaveLength(1);

    // Duplicate event is ignored
    const second = await request(service.app)
      .post('/internal/events/process')
      .set(procHeaders)
      .send(event);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ duplicate: true, created: 0, deliveriesQueued: 0 });

    // User lists notifications & delivery history
    const listRes = await request(service.app)
      .get('/api/v1/notifications?unreadOnly=true')
      .set('Authorization', `Bearer ${userToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.items).toHaveLength(1);
    expect(listRes.body.unreadCount).toBe(1);
    const notifId = listRes.body.items[0].id as string;

    const delivRes = await request(service.app)
      .get(`/api/v1/notifications/${notifId}/deliveries`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(delivRes.status).toBe(200);
    expect(delivRes.body.items).toHaveLength(2);
    expect(delivRes.body.items.every((d: { status: string }) => d.status === 'SENT')).toBe(true);

    // Mark read
    const readRes = await request(service.app)
      .post(`/api/v1/notifications/${notifId}/read`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(readRes.status).toBe(200);
    expect(readRes.body.readAt).not.toBeNull();
  });

  it('retries failed deliveries and moves exhausted deliveries to DEAD_LETTER', async () => {
    const userToken = tokenFor(userId);
    shouldFailEmail = true;

    const event = createDomainEvent({
      type: EventType.LICENSE_REVIEWED,
      producer: 'identity',
      aggregateType: 'ExporterLicense',
      aggregateId: new mongoose.Types.ObjectId().toString(),
      correlationId: 'dlq-test-1',
      data: {
        licenseId: new mongoose.Types.ObjectId().toString(),
        exporterId: userId,
        decision: 'APPROVED',
        reviewedBy: sellerId,
      },
    });
    const procHeaders = signInternalHeaders({
      method: 'POST',
      path: '/internal/events/process',
      service: 'relay',
      secret: INTERNAL_SECRET,
      correlationId: 'dlq-test-1',
    });
    await request(service.app).post('/internal/events/process').set(procHeaders).send(event).expect(200);

    const listRes = await request(service.app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${userToken}`);
    const notifId = listRes.body.items[0].id as string;

    const deliv1 = await request(service.app)
      .get(`/api/v1/notifications/${notifId}/deliveries`)
      .set('Authorization', `Bearer ${userToken}`);
    const emailDelivery = deliv1.body.items.find((d: { channel: string }) => d.channel === 'EMAIL');
    expect(emailDelivery.status).toBe('FAILED');
    expect(emailDelivery.attempts).toBe(1);

    // Second attempt reaches DELIVERY_MAX_ATTEMPTS (2) -> DEAD_LETTER
    const retryPath = `/internal/deliveries/${emailDelivery.id}/retry`;
    const retryHeaders = signInternalHeaders({
      method: 'POST',
      path: retryPath,
      service: 'worker',
      secret: INTERNAL_SECRET,
      correlationId: 'dlq-retry-1',
    });
    const retryRes = await request(service.app).post(retryPath).set(retryHeaders);
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.status).toBe('DEAD_LETTER');
    expect(retryRes.body.attempts).toBe(2);
  });

  it('respects expiry alert preferences and runs scheduled expiry scan', async () => {
    const userToken = tokenFor(userId);

    // Disable listing expiry alerts
    const prefRes = await request(service.app)
      .patch('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ listingExpiryAlerts: false });
    expect(prefRes.status).toBe(200);
    expect(prefRes.body.listingExpiryAlerts).toBe(false);

    const expiryEvt = createDomainEvent({
      type: EventType.SUPPLY_EXPIRING,
      producer: 'listings',
      aggregateType: 'Supply',
      aggregateId: new mongoose.Types.ObjectId().toString(),
      correlationId: 'exp-pref-1',
      data: {
        supplyId: new mongoose.Types.ObjectId().toString(),
        representativeId: userId,
        stationId: new mongoose.Types.ObjectId().toString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        remainingSeconds: 3600,
        quantityGrams: 5000,
        thresholdHours: 6,
      },
    });
    const procHeaders = signInternalHeaders({
      method: 'POST',
      path: '/internal/events/process',
      service: 'relay',
      secret: INTERNAL_SECRET,
      correlationId: 'exp-pref-1',
    });
    const res = await request(service.app).post('/internal/events/process').set(procHeaders).send(expiryEvt);
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(0);

    // Scheduled expiry scan invokes listings + trading expiry endpoints
    const scanHeaders = signInternalHeaders({
      method: 'POST',
      path: '/internal/jobs/expiry-scan',
      service: 'scheduler',
      secret: INTERNAL_SECRET,
      correlationId: 'scan-1',
    });
    const scanRes = await request(service.app).post('/internal/jobs/expiry-scan').set(scanHeaders);
    expect(scanRes.status).toBe(200);
    expect(scanRes.body).toEqual({
      expiredSupplies: 2,
      expiredOffers: 1,
      alertsQueued: 3,
      expiredNegotiations: 1,
    });
    expect(expiryCalls).toBe(2);
  });
});

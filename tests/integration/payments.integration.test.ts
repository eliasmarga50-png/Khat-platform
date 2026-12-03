import { createHmac, generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  signAccessToken,
  signInternalHeaders,
  type BaseEnv,
} from '../../packages/platform/src/index.js';
import type { PaymentsEnv } from '../../services/payments/src/config.js';
import { buildPaymentsService, type PaymentsService } from '../../services/payments/src/build.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const INTERNAL_SECRET = 'test-internal-hmac-secret-at-least-32-chars';
const CHAPA_WEBHOOK_SECRET = 'test-chapa-webhook-secret-123';

describe('Payments Service Integration (Intents, Webhooks, Duplicate Protection & Refunds)', () => {
  let mongod: MongoMemoryServer;
  let mockTradingServer: http.Server;
  let service: PaymentsService;
  const syncedStatuses: Array<{ orderId: string; paymentStatus: string }> = [];

  const payerId = new mongoose.Types.ObjectId().toString();
  const payeeId = new mongoose.Types.ObjectId().toString();
  const adminId = new mongoose.Types.ObjectId().toString();
  const outsiderId = new mongoose.Types.ObjectId().toString();

  function tokenFor(sub: string, role: 'FARMER_REP' | 'EXPORTER' | 'BUYER' | 'ADMIN') {
    return signAccessToken(
      { sub, role, stationIds: [], tokenVersion: 0 },
      { privateKey, publicKey, issuer: 'khat-trade', audience: 'khat-api', accessTtlSeconds: 600 },
    ).token;
  }

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    mockTradingServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { paymentStatus?: string }) : {};
        const match = req.url?.match(/\/internal\/orders\/([a-f\d]{24})\/payment-status/i);
        if (match?.[1] && body.paymentStatus) {
          syncedStatuses.push({ orderId: match[1], paymentStatus: body.paymentStatus });
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => mockTradingServer.listen(0, '127.0.0.1', resolve));
    const addr = mockTradingServer.address() as { port: number };

    const env: BaseEnv & PaymentsEnv = {
      NODE_ENV: 'test',
      SERVICE_NAME: 'payments',
      PORT: 4004,
      LOG_LEVEL: 'error',
      MONGODB_URI: mongod.getUri(),
      MONGODB_DB: 'khat_payments_test',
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
      TRADING_SERVICE_URL: `http://127.0.0.1:${addr.port}`,
      PAYMENT_MODE: 'SANDBOX',
      PAYMENT_INTENT_TTL_MINUTES: 60,
      PAYMENT_MAX_RETRY_ATTEMPTS: 3,
      PAYMENT_ALLOW_SANDBOX_SIMULATION: true,
      PAYMENTS_FARMER_TO_EXPORTER_REQUIRED: false,
      PAYMENTS_FARMER_TO_EXPORTER_PROVIDERS: ['CHAPA', 'TELEBIRR'],
      PAYMENTS_FARMER_TO_EXPORTER_CURRENCIES: ['ETB'],
      PAYMENTS_EXPORTER_TO_BUYER_REQUIRED: true,
      PAYMENTS_EXPORTER_TO_BUYER_PROVIDERS: ['CHAPA', 'TELEBIRR'],
      PAYMENTS_EXPORTER_TO_BUYER_CURRENCIES: ['ETB', 'USD'],
      CHAPA_ENABLED: true,
      CHAPA_WEBHOOK_SECRET,
      CHAPA_BASE_URL: 'https://api.chapa.co/v1',
      CHAPA_CURRENCIES: ['ETB'],
      CHAPA_REFUNDS_SUPPORTED: true,
      TELEBIRR_ENABLED: true,
      TELEBIRR_WEBHOOK_SECRET: 'test-telebirr-secret',
      TELEBIRR_BASE_URL: 'https://developerportal.ethiotelebirr.et/apiaccess/payment/gateway',
      TELEBIRR_CURRENCIES: ['ETB'],
      TELEBIRR_REFUNDS_SUPPORTED: false,
      ENABLE_OUTBOX_RELAY: false,
    };
    service = await buildPaymentsService({ env });
  });

  afterAll(async () => {
    await service?.close();
    await new Promise<void>((resolve) => mockTradingServer?.close(() => resolve()));
    await mongod?.stop();
  });

  beforeEach(async () => {
    syncedStatuses.length = 0;
    await Promise.all([
      service.db.models.PaymentIntent.deleteMany({}),
      service.db.models.WebhookEvent.deleteMany({}),
      service.db.audit.deleteMany({}),
      service.db.outbox.deleteMany({}),
    ]);
  });

  it('creates payment intent, verifies Chapa webhook, blocks duplicates, and processes admin refund', async () => {
    const buyerToken = tokenFor(payerId, 'BUYER');
    const outsiderToken = tokenFor(outsiderId, 'BUYER');
    const adminToken = tokenFor(adminId, 'ADMIN');
    const orderId = new mongoose.Types.ObjectId().toString();

    const cfgRes = await request(service.app)
      .get('/api/v1/payments/config')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.policies).toHaveLength(2);

    const internalHeaders = signInternalHeaders({
      method: 'POST',
      path: '/internal/payments/intents',
      service: 'trading',
      secret: INTERNAL_SECRET,
      correlationId: 'pay-int-1',
    });
    const createRes = await request(service.app)
      .post('/internal/payments/intents')
      .set(internalHeaders)
      .send({
        orderId,
        orderType: 'SALE',
        stage: 'EXPORTER_TO_BUYER',
        payerId,
        payeeId,
        amountMinor: 50_000,
        currency: 'ETB',
        provider: 'CHAPA',
        description: 'Khat export order',
      });
    expect(createRes.status).toBe(201);
    const paymentId = createRes.body.id as string;
    const reference = createRes.body.reference as string;

    // Resource-based auth blocks unrelated user
    await request(service.app)
      .get(`/api/v1/payments/${paymentId}`)
      .set('Authorization', `Bearer ${outsiderToken}`)
      .expect(403);

    const webhookBody = JSON.stringify({
      tx_ref: reference,
      reference: 'chapa-live-123',
      status: 'success',
      amount: '500.00',
      currency: 'ETB',
    });
    const sig = createHmac('sha256', CHAPA_WEBHOOK_SECRET).update(webhookBody).digest('hex');

    // Invalid signature rejected
    await request(service.app)
      .post('/api/v1/payments/webhooks/chapa')
      .set('Content-Type', 'application/json')
      .set('x-chapa-signature', 'invalid')
      .send(webhookBody)
      .expect(401);

    // Valid webhook succeeds and syncs order
    const whRes = await request(service.app)
      .post('/api/v1/payments/webhooks/chapa')
      .set('Content-Type', 'application/json')
      .set('x-chapa-signature', sig)
      .send(webhookBody);
    expect(whRes.status).toBe(200);
    expect(whRes.body).toEqual({ received: true, duplicate: false, verified: true });
    expect(syncedStatuses).toEqual([{ orderId, paymentStatus: 'PAID' }]);

    // Duplicate webhook is idempotently ignored
    const dupRes = await request(service.app)
      .post('/api/v1/payments/webhooks/chapa')
      .set('Content-Type', 'application/json')
      .set('x-chapa-signature', sig)
      .send(webhookBody);
    expect(dupRes.status).toBe(200);
    expect(dupRes.body).toEqual({ received: true, duplicate: true, verified: true });

    // Admin refunds full amount -> syncs REFUNDED to trading
    const refundRes = await request(service.app)
      .post(`/api/v1/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ amountMinor: 50_000, reason: 'Order cancelled by agreement' });
    expect(refundRes.status).toBe(200);
    expect(refundRes.body.status).toBe('REFUNDED');
    expect(syncedStatuses.at(-1)).toEqual({ orderId, paymentStatus: 'REFUNDED' });
  });
});

import { generateKeyPairSync } from 'node:crypto';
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
import type { TradingEnv } from '../../services/trading/src/config.js';
import {
  verifyNegotiationHistoryChain,
  verifyOrderHistoryChain,
} from '../../services/trading/src/domain.js';
import { buildTradingService, type TradingService } from '../../services/trading/src/build.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const INTERNAL_SECRET = 'test-internal-hmac-secret-at-least-32-chars';

describe('Trading Workflows A (Farmer -> Exporter) and B (Exporter -> Foreign Buyer)', () => {
  let mongod: MongoMemoryServer;
  let mockServer: http.Server;
  let mockBaseUrl: string;
  let service: TradingService;

  const repId = new mongoose.Types.ObjectId().toString();
  const exporterId = new mongoose.Types.ObjectId().toString();
  const buyerId = new mongoose.Types.ObjectId().toString();
  const stationId = new mongoose.Types.ObjectId().toString();
  const supplyId = new mongoose.Types.ObjectId().toString();
  const offerId = new mongoose.Types.ObjectId().toString();
  const reservationId = new mongoose.Types.ObjectId().toString();
  const paymentIntentId = new mongoose.Types.ObjectId().toString();
  let releasedReservationCount = 0;
  let consumedReservationCount = 0;

  function tokenFor(sub: string, role: 'FARMER_REP' | 'EXPORTER' | 'BUYER' | 'ADMIN') {
    return signAccessToken(
      { sub, role, stationIds: role === 'FARMER_REP' ? [stationId] : [], tokenVersion: 0 },
      { privateKey, publicKey, issuer: 'khat-trade', audience: 'khat-api', accessTtlSeconds: 600 },
    ).token;
  }

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();

    mockServer = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        const parsed = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
        const future = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

        if (req.url === `/internal/users/${exporterId}/context`) {
          res.end(
            JSON.stringify({
              userId: exporterId,
              role: 'EXPORTER',
              status: 'ACTIVE',
              fullName: 'Verified Exporter',
              email: 'exporter@khat.test',
              stationIds: [],
              stations: [],
              exporterVerificationStatus: 'APPROVED',
              activeLicenseExpiresAt: future,
            }),
          );
          return;
        }
        if (req.url === `/internal/supplies/${supplyId}`) {
          res.end(
            JSON.stringify({
              id: supplyId,
              representativeId: repId,
              stationId,
              stationName: 'Aweday 01',
              quantityGrams: 50_000,
              reservedGrams: 0,
              soldGrams: 0,
              remainingGrams: 50_000,
              status: 'ACTIVE',
              expiresAt: future,
              availableAt: new Date().toISOString(),
            }),
          );
          return;
        }
        if (req.url === `/internal/offers/${offerId}/purchase-validation`) {
          res.end(
            JSON.stringify({
              offerId,
              exporterId,
              remainingGrams: 30_000,
              pricePerKgMinor: 5000,
              currency: 'USD',
              availableUntil: future,
              status: 'ACTIVE',
            }),
          );
          return;
        }
        if (req.url === '/internal/reservations' && req.method === 'POST') {
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              reservationId,
              resourceType: parsed.resourceType,
              resourceId: parsed.resourceId,
              orderId: parsed.orderId,
              quantityGrams: parsed.quantityGrams,
              remainingGrams: 10_000,
              expiresAt: future,
            }),
          );
          return;
        }
        if (req.url === `/internal/reservations/${reservationId}/release` && req.method === 'POST') {
          releasedReservationCount += 1;
          res.end(
            JSON.stringify({
              reservationId,
              resourceType: 'OFFER',
              resourceId: offerId,
              orderId: new mongoose.Types.ObjectId().toString(),
              quantityGrams: 10_000,
              remainingGrams: 30_000,
              expiresAt: future,
            }),
          );
          return;
        }
        if (req.url === `/internal/reservations/${reservationId}/consume` && req.method === 'POST') {
          consumedReservationCount += 1;
          res.end(
            JSON.stringify({
              reservationId,
              resourceType: 'SUPPLY',
              resourceId: supplyId,
              orderId: new mongoose.Types.ObjectId().toString(),
              quantityGrams: 20_000,
              remainingGrams: 30_000,
              expiresAt: future,
            }),
          );
          return;
        }
        if (req.url === '/internal/payments/intents' && req.method === 'POST') {
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              id: paymentIntentId,
              orderId: parsed.orderId,
              orderType: parsed.orderType,
              stage: parsed.stage,
              payerId: parsed.payerId,
              payeeId: parsed.payeeId,
              amountMinor: parsed.amountMinor,
              currency: parsed.currency,
              provider: parsed.provider,
              status: 'PENDING',
              checkoutUrl: 'https://checkout.test/pay',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'Not found' }));
      });
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address() as { port: number };
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;

    const env: BaseEnv & TradingEnv = {
      NODE_ENV: 'test',
      SERVICE_NAME: 'trading',
      PORT: 4003,
      LOG_LEVEL: 'error',
      MONGODB_URI: mongod.getUri(),
      MONGODB_DB: 'khat_trading_test',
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
      NEGOTIATION_TTL_HOURS: 72,
      LOCAL_TRADE_CURRENCY: 'ETB',
      PAYMENTS_FARMER_TO_EXPORTER_REQUIRED: false,
      PAYMENTS_EXPORTER_TO_BUYER_REQUIRED: true,
      PAYMENT_ALLOWED_PROVIDERS: ['CHAPA', 'TELEBIRR'],
      PAYMENT_SUPPORTED_CURRENCIES: ['ETB', 'USD'],
      ALLOW_PARTY_CANCEL_BEFORE_READY: true,
      LISTINGS_SERVICE_URL: mockBaseUrl,
      IDENTITY_SERVICE_URL: mockBaseUrl,
      PAYMENTS_SERVICE_URL: mockBaseUrl,
      ENABLE_OUTBOX_RELAY: false,
    };

    service = await buildTradingService({ env });
  });

  afterAll(async () => {
    await service?.close();
    await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
    await mongod?.stop();
  });

  beforeEach(async () => {
    releasedReservationCount = 0;
    consumedReservationCount = 0;
    await Promise.all([
      service.db.models.Negotiation.deleteMany({}),
      service.db.models.Order.deleteMany({}),
      service.db.idempotency.deleteMany({}),
      service.db.audit.deleteMany({}),
      service.db.outbox.deleteMany({}),
    ]);
  });

  it('executes Workflow A (Farmer Rep -> Exporter) with counteroffer, acceptance, and immutable history', async () => {
    const repToken = tokenFor(repId, 'FARMER_REP');
    const expToken = tokenFor(exporterId, 'EXPORTER');

    // Wrong currency rejected
    const badCurrency = await request(service.app)
      .post('/api/v1/negotiations')
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'neg-a-bad-curr')
      .send({
        stage: 'FARMER_TO_EXPORTER',
        resourceId: supplyId,
        terms: {
          quantityGrams: 20_000,
          pricePerKgMinor: 2500,
          currency: 'USD',
          qualityRequirements: 'Grade A',
          collectionTerms: 'Aweday Station',
          deliveryTerms: 'Pickup at station',
        },
      });
    expect(badCurrency.status).toBe(400);

    // Exporter opens negotiation
    const createRes = await request(service.app)
      .post('/api/v1/negotiations')
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'neg-a-1')
      .send({
        stage: 'FARMER_TO_EXPORTER',
        resourceId: supplyId,
        terms: {
          quantityGrams: 20_000,
          pricePerKgMinor: 2500,
          currency: 'ETB',
          qualityRequirements: 'Grade A fresh',
          collectionTerms: 'Aweday Station',
          deliveryTerms: 'Pickup at station',
        },
        message: 'Initial offer at 25 ETB/kg',
      });
    expect(createRes.status).toBe(201);
    const negId = createRes.body.id as string;

    // Out-of-turn proposal by exporter is rejected
    const outOfTurn = await request(service.app)
      .post(`/api/v1/negotiations/${negId}/proposals`)
      .set('Authorization', `Bearer ${expToken}`)
      .send({
        termsVersion: 1,
        terms: createRes.body.currentTerms,
      });
    expect(outOfTurn.status).toBe(403);

    // Farmer Rep counteroffers
    const counterRes = await request(service.app)
      .post(`/api/v1/negotiations/${negId}/proposals`)
      .set('Authorization', `Bearer ${repToken}`)
      .send({
        termsVersion: 1,
        terms: {
          ...createRes.body.currentTerms,
          pricePerKgMinor: 2800,
        },
        message: '28 ETB/kg',
      });
    expect(counterRes.status).toBe(200);
    expect(counterRes.body.termsVersion).toBe(2);

    // Exporter accepts -> creates PURCHASE order
    const acceptRes = await request(service.app)
      .post(`/api/v1/negotiations/${negId}/accept`)
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'neg-a-accept-1')
      .send({ termsVersion: 2 });
    expect(acceptRes.status).toBe(201);
    expect(acceptRes.body.order.type).toBe('PURCHASE');
    expect(acceptRes.body.order.status).toBe('CONFIRMED');
    expect(acceptRes.body.order.amountMinor).toBe(56_000);
    expect(acceptRes.body.order.acceptances.map((a: { role: string }) => a.role)).toEqual([
      'FARMER_REP',
      'EXPORTER',
    ]);
    const orderId = acceptRes.body.order.id as string;

    // Cannot complete before ready
    const prematureComplete = await request(service.app)
      .post(`/api/v1/orders/${orderId}/complete`)
      .set('Authorization', `Bearer ${expToken}`)
      .send({});
    expect(prematureComplete.status).toBe(409);

    // Farmer Rep marks ready, Exporter completes -> consumes reservation
    await request(service.app)
      .post(`/api/v1/orders/${orderId}/ready`)
      .set('Authorization', `Bearer ${repToken}`)
      .send({ handoverLocation: 'Aweday Gate 2' })
      .expect(200);

    const completeRes = await request(service.app)
      .post(`/api/v1/orders/${orderId}/complete`)
      .set('Authorization', `Bearer ${expToken}`)
      .send({ reason: 'Received in good condition' });
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.status).toBe('COMPLETED');
    expect(consumedReservationCount).toBe(1);

    // Verify immutable hash chains in DB
    const negDoc = await service.db.models.Negotiation.findById(negId).lean();
    const orderDoc = await service.db.models.Order.findById(orderId).lean();
    expect(verifyNegotiationHistoryChain(negDoc!.history)).toBe(true);
    expect(verifyOrderHistoryChain(orderDoc!.statusHistory)).toBe(true);
  });

  it('executes Workflow B (Exporter -> Foreign Buyer) with payment coordination and cancellation rules', async () => {
    const expToken = tokenFor(exporterId, 'EXPORTER');
    const buyerToken = tokenFor(buyerId, 'BUYER');

    const createRes = await request(service.app)
      .post('/api/v1/negotiations')
      .set('Authorization', `Bearer ${buyerToken}`)
      .set('Idempotency-Key', 'neg-b-1')
      .send({
        stage: 'EXPORTER_TO_BUYER',
        resourceId: offerId,
        terms: {
          quantityGrams: 10_000,
          pricePerKgMinor: 5000,
          currency: 'USD',
          qualityRequirements: 'Export Grade A',
          collectionTerms: 'Bole Cargo Terminal',
          deliveryTerms: 'CIF Djibouti',
        },
      });
    expect(createRes.status).toBe(201);
    const negId = createRes.body.id as string;

    // Exporter accepts buyer's initial offer -> creates SALE order in PENDING_PAYMENT
    const acceptRes = await request(service.app)
      .post(`/api/v1/negotiations/${negId}/accept`)
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'neg-b-accept-1')
      .send({ termsVersion: 1 });
    expect(acceptRes.status).toBe(201);
    expect(acceptRes.body.order.type).toBe('SALE');
    expect(acceptRes.body.order.status).toBe('PENDING_PAYMENT');
    expect(acceptRes.body.order.paymentRequired).toBe(true);
    const orderId = acceptRes.body.order.id as string;

    // Buyer initiates payment intent
    const payRes = await request(service.app)
      .post(`/api/v1/orders/${orderId}/payment`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ provider: 'CHAPA' });
    expect(payRes.status).toBe(201);
    expect(payRes.body.payment.id).toBe(paymentIntentId);

    // Payments service confirms payment via internal endpoint -> CONFIRMED
    const confirmPath = `/internal/orders/${orderId}/payment-status`;
    const confirmHeaders = signInternalHeaders({
      method: 'POST',
      path: confirmPath,
      service: 'payments',
      secret: INTERNAL_SECRET,
      correlationId: 'pay-confirm-1',
    });
    const confirmRes = await request(service.app)
      .post(confirmPath)
      .set(confirmHeaders)
      .send({ paymentStatus: 'PAID', paymentIntentId });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.status).toBe('CONFIRMED');
    expect(confirmRes.body.paymentStatus).toBe('PAID');

    // Paid order cannot be cancelled directly (must use refund)
    const cancelPaid = await request(service.app)
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ reason: 'Changed mind' });
    expect(cancelPaid.status).toBe(409);

    // Exporter marks ready -> Buyer completes
    await request(service.app)
      .post(`/api/v1/orders/${orderId}/ready`)
      .set('Authorization', `Bearer ${expToken}`)
      .send({})
      .expect(200);
    const completeRes = await request(service.app)
      .post(`/api/v1/orders/${orderId}/complete`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({});
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.status).toBe('COMPLETED');

    // Separate unpaid negotiation cancelled before ready releases reservation
    const neg2 = await request(service.app)
      .post('/api/v1/negotiations')
      .set('Authorization', `Bearer ${buyerToken}`)
      .set('Idempotency-Key', 'neg-b-2')
      .send({
        stage: 'EXPORTER_TO_BUYER',
        resourceId: offerId,
        terms: createRes.body.currentTerms,
      });
    const acc2 = await request(service.app)
      .post(`/api/v1/negotiations/${neg2.body.id}/accept`)
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'neg-b-accept-2')
      .send({ termsVersion: 1 });
    const cancelUnpaid = await request(service.app)
      .post(`/api/v1/orders/${acc2.body.order.id}/cancel`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ reason: 'Cancelled before payment' });
    expect(cancelUnpaid.status).toBe(200);
    expect(cancelUnpaid.body.status).toBe('CANCELLED');
    expect(releasedReservationCount).toBe(1);
  });
});

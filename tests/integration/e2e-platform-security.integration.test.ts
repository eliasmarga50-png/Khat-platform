import { createHmac, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, type BaseEnv } from '../../packages/platform/src/index.js';
import { buildGatewayService, type GatewayService } from '../../services/gateway/src/build.js';
import { buildIdentityService, type IdentityService } from '../../services/identity/src/build.js';
import { buildListingsService, type ListingsService } from '../../services/listings/src/build.js';
import {
  buildNotificationsService,
  type NotificationsService,
} from '../../services/notifications/src/build.js';
import { buildPaymentsService, type PaymentsService } from '../../services/payments/src/build.js';
import { buildTradingService, type TradingService } from '../../services/trading/src/build.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const INTERNAL_SECRET = 'e2e-internal-hmac-secret-at-least-32-chars';
const CHAPA_WEBHOOK_SECRET = 'e2e-chapa-webhook-secret-123';

function listenApp(app: Parameters<typeof http.createServer>[0]) {
  return new Promise<{ server: http.Server; url: string }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe('End-to-End Platform Workflows, Gateway Security & Concurrency', () => {
  let mongod: MongoMemoryServer;
  let storageDir: string;
  let identity: IdentityService;
  let listings: ListingsService;
  let trading: TradingService;
  let payments: PaymentsService;
  let notifications: NotificationsService;
  let gateway: GatewayService;
  const servers: http.Server[] = [];
  let gwUrl = '';

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    storageDir = await mkdtemp(join(tmpdir(), 'khat-e2e-'));
    const mongoUri = mongod.getUri();

    const commonBase = (serviceName: string): BaseEnv => ({
      NODE_ENV: 'test',
      SERVICE_NAME: serviceName,
      PORT: 0,
      LOG_LEVEL: 'error',
      MONGODB_URI: mongoUri,
      MONGODB_TRANSACTIONS: false,
      JWT_PUBLIC_KEY: publicKey,
      JWT_PRIVATE_KEY: privateKey,
      JWT_ISSUER: 'khat-trade',
      JWT_AUDIENCE: 'khat-api',
      JWT_ACCESS_TTL_SECONDS: 600,
      REFRESH_TOKEN_TTL_DAYS: 14,
      INTERNAL_HMAC_SECRET: INTERNAL_SECRET,
      TRUST_PROXY: 'loopback',
      CORS_ORIGINS: 'http://localhost:5173',
      WEB_APP_URL: 'http://localhost:5173',
      PUBLIC_API_URL: 'http://127.0.0.1:4000',
      SERVICE_REQUEST_TIMEOUT_MS: 5000,
      SERVICE_MAX_RETRIES: 0,
      STRICT_STARTUP: true,
    });

    identity = await buildIdentityService({
      env: {
        ...commonBase('identity'),
        MONGODB_DB: 'khat_identity_e2e',
        REFRESH_COOKIE_NAME: 'khat_refresh',
        COOKIE_SAME_SITE: 'lax',
        PASSWORD_RESET_TTL_MINUTES: 30,
        MAX_LOGIN_ATTEMPTS: 5,
        LOGIN_LOCK_MINUTES: 15,
        SESSION_ABSOLUTE_DAYS: 30,
        DEV_RETURN_RESET_TOKEN: true,
        ENABLE_OUTBOX_RELAY: false,
      },
    });
    const idSrv = await listenApp(identity.app);
    servers.push(idSrv.server);

    // Pre-allocate listings/trading/payments/notifications URLs by starting them sequentially
    const placeholderUrl = 'http://127.0.0.1:59999';
    listings = await buildListingsService({
      env: {
        ...commonBase('listings'),
        MONGODB_DB: 'khat_listings_e2e',
        KHAT_FRESHNESS_WINDOW_HOURS: 48,
        EXPIRY_ALERT_THRESHOLDS_HOURS: [12, 6, 1],
        RESERVATION_ENABLED: true,
        UPLOAD_MAX_BYTES: 5_000_000,
        UPLOAD_ALLOWED_CONTENT_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
        STORAGE_DRIVER: 'local',
        LOCAL_STORAGE_DIR: storageDir,
        S3_FORCE_PATH_STYLE: false,
        IDENTITY_SERVICE_URL: idSrv.url,
        TRADING_SERVICE_URL: placeholderUrl,
        ENABLE_OUTBOX_RELAY: false,
      },
    });
    const listSrv = await listenApp(listings.app);
    servers.push(listSrv.server);

    payments = await buildPaymentsService({
      env: {
        ...commonBase('payments'),
        MONGODB_DB: 'khat_payments_e2e',
        TRADING_SERVICE_URL: placeholderUrl,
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
        TELEBIRR_WEBHOOK_SECRET: 'e2e-telebirr-secret',
        TELEBIRR_BASE_URL: 'https://developerportal.ethiotelebirr.et/apiaccess/payment/gateway',
        TELEBIRR_CURRENCIES: ['ETB'],
        TELEBIRR_REFUNDS_SUPPORTED: false,
        ENABLE_OUTBOX_RELAY: false,
      },
    });
    const paySrv = await listenApp(payments.app);
    servers.push(paySrv.server);

    trading = await buildTradingService({
      env: {
        ...commonBase('trading'),
        MONGODB_DB: 'khat_trading_e2e',
        NEGOTIATION_TTL_HOURS: 72,
        LOCAL_TRADE_CURRENCY: 'ETB',
        PAYMENTS_FARMER_TO_EXPORTER_REQUIRED: false,
        PAYMENTS_EXPORTER_TO_BUYER_REQUIRED: true,
        PAYMENT_ALLOWED_PROVIDERS: ['CHAPA', 'TELEBIRR'],
        PAYMENT_SUPPORTED_CURRENCIES: ['ETB', 'USD'],
        ALLOW_PARTY_CANCEL_BEFORE_READY: true,
        IDENTITY_SERVICE_URL: idSrv.url,
        LISTINGS_SERVICE_URL: listSrv.url,
        PAYMENTS_SERVICE_URL: paySrv.url,
        ENABLE_OUTBOX_RELAY: false,
      },
    });
    const trdSrv = await listenApp(trading.app);
    servers.push(trdSrv.server);

    // Wire circular URLs back onto listings & payments env
    listings.env.TRADING_SERVICE_URL = trdSrv.url;
    payments.env.TRADING_SERVICE_URL = trdSrv.url;

    notifications = await buildNotificationsService({
      env: {
        ...commonBase('notifications'),
        MONGODB_DB: 'khat_notifications_e2e',
        IDENTITY_SERVICE_URL: idSrv.url,
        LISTINGS_SERVICE_URL: listSrv.url,
        TRADING_SERVICE_URL: trdSrv.url,
        EMAIL_DRIVER: 'log',
        EMAIL_FROM: 'noreply@khat.test',
        SMS_DRIVER: 'log',
        SMS_SENDER_ID: 'KhatTrade',
        DELIVERY_MAX_ATTEMPTS: 3,
        DELIVERY_BACKOFF_MS: 100,
        EXPIRY_SCAN_INTERVAL_MS: 60_000,
        ENABLE_BACKGROUND_WORKERS: false,
      },
    });
    const notifSrv = await listenApp(notifications.app);
    servers.push(notifSrv.server);

    gateway = await buildGatewayService({
      env: {
        ...commonBase('gateway'),
        IDENTITY_SERVICE_URL: idSrv.url,
        LISTINGS_SERVICE_URL: listSrv.url,
        TRADING_SERVICE_URL: trdSrv.url,
        PAYMENTS_SERVICE_URL: paySrv.url,
        NOTIFICATIONS_SERVICE_URL: notifSrv.url,
        PROXY_TIMEOUT_MS: 5000,
        RATE_LIMIT_WINDOW_MS: 60_000,
        RATE_LIMIT_MAX: 500,
        AUTH_RATE_LIMIT_MAX: 100,
        WRITE_RATE_LIMIT_MAX: 200,
        WEBHOOK_RATE_LIMIT_MAX: 100,
        REQUIRE_REDIS_RATE_LIMIT: false,
      },
    });
    const gwSrv = await listenApp(gateway.app);
    servers.push(gwSrv.server);
    gwUrl = gwSrv.url;
  });

  afterAll(async () => {
    for (const s of servers) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    await gateway?.close();
    await notifications?.close();
    await trading?.close();
    await payments?.close();
    await listings?.close();
    await identity?.close();
    await mongod?.stop();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('completes full E2E Workflow A + Workflow B through the Gateway with concurrency & upload security', async () => {
    // Seed Admin
    await identity.db.models.User.create({
      email: 'e2e-admin@khat.test',
      passwordHash: await hashPassword('AdminPassword123'),
      fullName: 'E2E Admin',
      role: 'ADMIN',
      status: 'ACTIVE',
      stationIds: [],
      exporterVerificationStatus: 'NOT_SUBMITTED',
      passwordChangedAt: new Date(),
    });
    const adminSignIn = await request(gwUrl)
      .post('/api/v1/auth/sign-in')
      .send({ email: 'e2e-admin@khat.test', password: 'AdminPassword123' })
      .expect(200);
    const adminToken = adminSignIn.body.accessToken as string;

    // Admin creates kebele station & farmer representative
    const stationRes = await request(gwUrl)
      .post('/api/v1/admin/stations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Aweday Central', kebele: '01', woreda: 'Haramaya', region: 'Oromia' })
      .expect(201);
    const stationId = stationRes.body.id as string;

    await request(gwUrl)
      .post('/api/v1/admin/users/representatives')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'e2e-rep@khat.test',
        password: 'RepPassword123',
        fullName: 'Kebele Rep',
        stationIds: [stationId],
      })
      .expect(201);
    const repSignIn = await request(gwUrl)
      .post('/api/v1/auth/sign-in')
      .send({ email: 'e2e-rep@khat.test', password: 'RepPassword123' })
      .expect(200);
    const repToken = repSignIn.body.accessToken as string;

    // Exporter registers & gets license approved
    const expReg = await request(gwUrl)
      .post('/api/v1/auth/register')
      .send({
        email: 'e2e-exp@khat.test',
        password: 'ExpPassword123',
        fullName: 'E2E Exporter',
        role: 'EXPORTER',
      })
      .expect(201);
    const expToken = expReg.body.accessToken as string;

    const licRes = await request(gwUrl)
      .post('/api/v1/exporter-licenses')
      .set('Authorization', `Bearer ${expToken}`)
      .send({
        licenseNumber: 'E2E-LIC-001',
        issuingAuthority: 'Ministry of Trade',
        expiresAt: new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString(),
      })
      .expect(201);
    await request(gwUrl)
      .post(`/api/v1/admin/exporter-licenses/${licRes.body.id}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'APPROVED', reason: 'Verified' })
      .expect(200);

    // Farmer Rep creates & publishes 50kg supply
    const now = Date.now();
    const supplyRes = await request(gwUrl)
      .post('/api/v1/supplies')
      .set('Authorization', `Bearer ${repToken}`)
      .set('Idempotency-Key', 'e2e-sup-1')
      .send({
        stationId,
        quantityGrams: 50_000,
        harvestAt: new Date(now - 3600_000).toISOString(),
        availableAt: new Date(now).toISOString(),
        quality: { grade: 'A' },
      })
      .expect(201);
    const supplyId = supplyRes.body.id as string;

    // File upload security: reject SVG payload & block path traversal
    await request(gwUrl)
      .post(`/api/v1/supplies/${supplyId}/photos`)
      .set('Authorization', `Bearer ${repToken}`)
      .attach('photo', Buffer.from('<svg><script>alert(1)</script></svg>'), 'evil.svg')
      .expect(415);
    await request(gwUrl).get('/api/v1/media/..%2F..%2Fetc%2Fpasswd').expect(404);

    await request(gwUrl)
      .post(`/api/v1/supplies/${supplyId}/publish`)
      .set('Authorization', `Bearer ${repToken}`)
      .expect(200);

    // Concurrency test: 2 negotiations each requesting 30kg (total 60kg > 50kg available)
    const neg1 = await request(gwUrl)
      .post('/api/v1/negotiations')
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'e2e-neg-a1')
      .send({
        stage: 'FARMER_TO_EXPORTER',
        resourceId: supplyId,
        terms: {
          quantityGrams: 30_000,
          pricePerKgMinor: 2500,
          currency: 'ETB',
          qualityRequirements: 'Grade A',
          collectionTerms: 'Aweday',
          deliveryTerms: 'Pickup',
        },
      })
      .expect(201);
    const neg2 = await request(gwUrl)
      .post('/api/v1/negotiations')
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'e2e-neg-a2')
      .send({
        stage: 'FARMER_TO_EXPORTER',
        resourceId: supplyId,
        terms: {
          quantityGrams: 30_000,
          pricePerKgMinor: 2500,
          currency: 'ETB',
          qualityRequirements: 'Grade A',
          collectionTerms: 'Aweday',
          deliveryTerms: 'Pickup',
        },
      })
      .expect(201);

    const [acc1, acc2] = await Promise.all([
      request(gwUrl)
        .post(`/api/v1/negotiations/${neg1.body.id}/accept`)
        .set('Authorization', `Bearer ${repToken}`)
        .set('Idempotency-Key', 'e2e-acc-1')
        .send({ termsVersion: 1 }),
      request(gwUrl)
        .post(`/api/v1/negotiations/${neg2.body.id}/accept`)
        .set('Authorization', `Bearer ${repToken}`)
        .set('Idempotency-Key', 'e2e-acc-2')
        .send({ termsVersion: 1 }),
    ]);
    const statuses = [acc1.status, acc2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const purchaseOrderId = (acc1.status === 201 ? acc1.body.order.id : acc2.body.order.id) as string;
    await request(gwUrl)
      .post(`/api/v1/orders/${purchaseOrderId}/ready`)
      .set('Authorization', `Bearer ${repToken}`)
      .send({})
      .expect(200);
    await request(gwUrl)
      .post(`/api/v1/orders/${purchaseOrderId}/complete`)
      .set('Authorization', `Bearer ${expToken}`)
      .send({})
      .expect(200);

    // Workflow B: Exporter creates & publishes 20kg offer in ETB -> Buyer purchases & pays via Chapa
    const offerRes = await request(gwUrl)
      .post('/api/v1/offers')
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'e2e-off-1')
      .send({
        sourcePurchaseOrderId: purchaseOrderId,
        title: 'Export Grade A Lot',
        quantityGrams: 20_000,
        pricePerKgMinor: 4000,
        currency: 'ETB',
        quality: { grade: 'A' },
        availableUntil: new Date(now + 24 * 3600_000).toISOString(),
      })
      .expect(201);
    await request(gwUrl)
      .post(`/api/v1/offers/${offerRes.body.id}/publish`)
      .set('Authorization', `Bearer ${expToken}`)
      .expect(200);

    const buyerReg = await request(gwUrl)
      .post('/api/v1/auth/register')
      .send({
        email: 'e2e-buyer@khat.test',
        password: 'BuyerPassword123',
        fullName: 'E2E Buyer',
        role: 'BUYER',
      })
      .expect(201);
    const buyerToken = buyerReg.body.accessToken as string;

    const negB = await request(gwUrl)
      .post('/api/v1/negotiations')
      .set('Authorization', `Bearer ${buyerToken}`)
      .set('Idempotency-Key', 'e2e-neg-b1')
      .send({
        stage: 'EXPORTER_TO_BUYER',
        resourceId: offerRes.body.id,
        terms: {
          quantityGrams: 20_000,
          pricePerKgMinor: 4000,
          currency: 'ETB',
          qualityRequirements: 'Export A',
          collectionTerms: 'Bole',
          deliveryTerms: 'CIF',
        },
      })
      .expect(201);

    const accB = await request(gwUrl)
      .post(`/api/v1/negotiations/${negB.body.id}/accept`)
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'e2e-acc-b1')
      .send({ termsVersion: 1 })
      .expect(201);
    const saleOrderId = accB.body.order.id as string;

    const payInit = await request(gwUrl)
      .post(`/api/v1/orders/${saleOrderId}/payment`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ provider: 'CHAPA' })
      .expect(201);
    const payRef = payInit.body.payment.reference as string;

    // Chapa webhook confirms payment -> order transitions to CONFIRMED
    const whBody = JSON.stringify({
      tx_ref: payRef,
      reference: 'chapa-e2e-999',
      status: 'success',
      amount: '800.00',
      currency: 'ETB',
    });
    const sig = createHmac('sha256', CHAPA_WEBHOOK_SECRET).update(whBody).digest('hex');
    await request(gwUrl)
      .post('/api/v1/payments/webhooks/chapa')
      .set('Content-Type', 'application/json')
      .set('x-chapa-signature', sig)
      .send(whBody)
      .expect(200);

    const orderAfterPay = await request(gwUrl)
      .get(`/api/v1/orders/${saleOrderId}`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .expect(200);
    expect(orderAfterPay.body.status).toBe('CONFIRMED');
    expect(orderAfterPay.body.paymentStatus).toBe('PAID');

    await request(gwUrl)
      .post(`/api/v1/orders/${saleOrderId}/ready`)
      .set('Authorization', `Bearer ${expToken}`)
      .send({})
      .expect(200);
    const completed = await request(gwUrl)
      .post(`/api/v1/orders/${saleOrderId}/complete`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({})
      .expect(200);
    expect(completed.body.status).toBe('COMPLETED');
  });
});

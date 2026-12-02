import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import request from 'supertest';
import sharp from 'sharp';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  signAccessToken,
  signInternalHeaders,
  type BaseEnv,
} from '../../packages/platform/src/index.js';
import type { ListingsEnv } from '../../services/listings/src/config.js';
import { buildListingsService, type ListingsService } from '../../services/listings/src/build.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const INTERNAL_SECRET = 'test-internal-hmac-secret-at-least-32-chars';

describe('Listings Supply, Perishability, Inventory, Offers & Reservations', () => {
  let mongod: MongoMemoryServer;
  let storageDir: string;
  let mockServer: http.Server;
  let mockBaseUrl: string;
  let service: ListingsService;

  const repId = new mongoose.Types.ObjectId().toString();
  const exporterId = new mongoose.Types.ObjectId().toString();
  const buyerId = new mongoose.Types.ObjectId().toString();
  const stationId = new mongoose.Types.ObjectId().toString();
  const purchaseOrderId = new mongoose.Types.ObjectId().toString();
  let latestSupplyId = '';

  function tokenFor(sub: string, role: 'FARMER_REP' | 'EXPORTER' | 'BUYER' | 'ADMIN') {
    return signAccessToken(
      { sub, role, stationIds: role === 'FARMER_REP' ? [stationId] : [], tokenVersion: 0 },
      { privateKey, publicKey, issuer: 'khat-trade', audience: 'khat-api', accessTtlSeconds: 600 },
    ).token;
  }

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    storageDir = await mkdtemp(join(tmpdir(), 'khat-listings-it-'));

    mockServer = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === `/internal/users/${repId}/context`) {
        res.end(
          JSON.stringify({
            userId: repId,
            role: 'FARMER_REP',
            status: 'ACTIVE',
            fullName: 'Kebele Rep',
            email: 'rep@khat.test',
            stationIds: [stationId],
            stations: [
              {
                id: stationId,
                name: 'Aweday Kebele 01',
                kebele: '01',
                woreda: 'Haramaya',
                region: 'Oromia',
                isActive: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
            exporterVerificationStatus: 'NOT_SUBMITTED',
            activeLicenseExpiresAt: null,
          }),
        );
        return;
      }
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
            activeLicenseExpiresAt: new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString(),
          }),
        );
        return;
      }
      if (req.url === `/internal/orders/${purchaseOrderId}/offer-source`) {
        res.end(
          JSON.stringify({
            id: purchaseOrderId,
            type: 'PURCHASE',
            negotiationId: new mongoose.Types.ObjectId().toString(),
            listingId: latestSupplyId,
            sellerId: repId,
            buyerId: exporterId,
            status: 'COMPLETED',
            terms: {
              quantityGrams: 40_000,
              pricePerKgMinor: 2000,
              currency: 'ETB',
            },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address() as { port: number };
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;

    const env: BaseEnv & ListingsEnv = {
      NODE_ENV: 'test',
      SERVICE_NAME: 'listings',
      PORT: 4002,
      LOG_LEVEL: 'error',
      MONGODB_URI: mongod.getUri(),
      MONGODB_DB: 'khat_listings_test',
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
      KHAT_FRESHNESS_WINDOW_HOURS: 48,
      EXPIRY_ALERT_THRESHOLDS_HOURS: [12, 6, 1],
      RESERVATION_ENABLED: true,
      UPLOAD_MAX_BYTES: 5_000_000,
      UPLOAD_ALLOWED_CONTENT_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
      STORAGE_DRIVER: 'local',
      LOCAL_STORAGE_DIR: storageDir,
      S3_FORCE_PATH_STYLE: false,
      TRADING_SERVICE_URL: mockBaseUrl,
      IDENTITY_SERVICE_URL: mockBaseUrl,
      ENABLE_OUTBOX_RELAY: false,
    };

    service = await buildListingsService({ env });
  });

  afterAll(async () => {
    await service?.close();
    await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
    await mongod?.stop();
    await rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await Promise.all([
      service.db.models.Supply.deleteMany({}),
      service.db.models.Offer.deleteMany({}),
      service.db.models.Reservation.deleteMany({}),
      service.db.models.OfferAllocation.deleteMany({}),
      service.db.idempotency.deleteMany({}),
      service.db.audit.deleteMany({}),
      service.db.outbox.deleteMany({}),
    ]);
  });

  it('creates, edits, uploads/deletes photos, publishes, suspends, and closes supplies with 48h expiry', async () => {
    const repToken = tokenFor(repId, 'FARMER_REP');
    const expToken = tokenFor(exporterId, 'EXPORTER');
    const now = Date.now();
    const harvestAt = new Date(now - 2 * 3600 * 1000).toISOString();
    const availableAt = new Date(now).toISOString();

    const createRes = await request(service.app)
      .post('/api/v1/supplies')
      .set('Authorization', `Bearer ${repToken}`)
      .set('Idempotency-Key', 'supply-create-1')
      .send({
        stationId,
        quantityGrams: 50_000,
        harvestAt,
        availableAt,
        quality: { grade: 'A', cultivar: 'Aweday' },
        notes: 'Fresh morning harvest',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.status).toBe('DRAFT');
    expect(createRes.body.freshnessWindowHours).toBe(48);
    const supplyId = createRes.body.id as string;

    // Upload and read photo via replaceable object storage
    const png = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 10, g: 120, b: 40 } },
    })
      .png()
      .toBuffer();
    const photoRes = await request(service.app)
      .post(`/api/v1/supplies/${supplyId}/photos`)
      .set('Authorization', `Bearer ${repToken}`)
      .attach('photo', png, 'khat.png');
    expect(photoRes.status).toBe(201);
    const photoKey = photoRes.body.key as string;
    const photoId = photoRes.body.id as string;

    const mediaRes = await request(service.app).get(`/api/v1/media/${photoKey}`);
    expect(mediaRes.status).toBe(200);
    expect(mediaRes.headers['content-type']).toBe('image/jpeg');

    // Draft supply is not visible to exporters
    const expListDraft = await request(service.app)
      .get('/api/v1/supplies')
      .set('Authorization', `Bearer ${expToken}`);
    expect(expListDraft.status).toBe(200);
    expect(expListDraft.body.items).toHaveLength(0);

    // Publish supply
    const pubRes = await request(service.app)
      .post(`/api/v1/supplies/${supplyId}/publish`)
      .set('Authorization', `Bearer ${repToken}`);
    expect(pubRes.status).toBe(200);
    expect(pubRes.body.status).toBe('ACTIVE');

    // Search & filter by minQuantityGrams
    const expListActive = await request(service.app)
      .get('/api/v1/supplies?q=Morning&minQuantityGrams=40000')
      .set('Authorization', `Bearer ${expToken}`);
    expect(expListActive.status).toBe(200);
    expect(expListActive.body.items).toHaveLength(1);

    // Suspend supply -> hidden from exporters
    const suspendRes = await request(service.app)
      .post(`/api/v1/supplies/${supplyId}/suspend`)
      .set('Authorization', `Bearer ${repToken}`)
      .send({ reason: 'Quality re-inspection' });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.status).toBe('SUSPENDED');

    const expListSuspended = await request(service.app)
      .get('/api/v1/supplies')
      .set('Authorization', `Bearer ${expToken}`);
    expect(expListSuspended.body.items).toHaveLength(0);

    // Delete photo and close supply
    const delPhoto = await request(service.app)
      .delete(`/api/v1/supplies/${supplyId}/photos/${photoId}`)
      .set('Authorization', `Bearer ${repToken}`);
    expect(delPhoto.status).toBe(204);

    const closeRes = await request(service.app)
      .post(`/api/v1/supplies/${supplyId}/close`)
      .set('Authorization', `Bearer ${repToken}`)
      .send({ reason: 'Sold locally' });
    expect(closeRes.status).toBe(200);
    expect(closeRes.body.status).toBe('CLOSED');
  });

  it('prevents expired supply from appearing available and runs expiry job', async () => {
    const expToken = tokenFor(exporterId, 'EXPORTER');
    const past = new Date(Date.now() - 3600 * 1000);
    await service.db.models.Supply.create({
      representativeId: repId,
      stationId,
      stationName: 'Aweday Kebele 01',
      quantityGrams: 20_000,
      harvestAt: new Date(past.getTime() - 48 * 3600 * 1000),
      availableAt: new Date(past.getTime() - 47 * 3600 * 1000),
      expiresAt: past,
      quality: { grade: 'B' },
      status: 'ACTIVE',
    });

    const listRes = await request(service.app)
      .get('/api/v1/supplies')
      .set('Authorization', `Bearer ${expToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.items).toHaveLength(0);

    const expireHeaders = signInternalHeaders({
      method: 'POST',
      path: '/internal/jobs/expire',
      service: 'scheduler',
      secret: INTERNAL_SECRET,
      correlationId: 'expire-test-1',
    });
    const jobRes = await request(service.app).post('/internal/jobs/expire').set(expireHeaders);
    expect(jobRes.status).toBe(200);
    expect(jobRes.body.expiredSupplies).toBe(1);
  });

  it('manages exporter purchased inventory, offers, and reservations', async () => {
    const repToken = tokenFor(repId, 'FARMER_REP');
    const expToken = tokenFor(exporterId, 'EXPORTER');
    const buyerToken = tokenFor(buyerId, 'BUYER');
    const now = Date.now();

    const supplyRes = await request(service.app)
      .post('/api/v1/supplies')
      .set('Authorization', `Bearer ${repToken}`)
      .set('Idempotency-Key', 'supply-for-offer-1')
      .send({
        stationId,
        quantityGrams: 40_000,
        harvestAt: new Date(now - 3600_000).toISOString(),
        availableAt: new Date(now).toISOString(),
        quality: { grade: 'A' },
      });
    latestSupplyId = supplyRes.body.id as string;

    const offerRes = await request(service.app)
      .post('/api/v1/offers')
      .set('Authorization', `Bearer ${expToken}`)
      .set('Idempotency-Key', 'offer-create-1')
      .send({
        sourcePurchaseOrderId: purchaseOrderId,
        title: 'Export Grade A Khat',
        quantityGrams: 25_000,
        pricePerKgMinor: 5000,
        currency: 'USD',
        quality: { grade: 'A' },
        availableUntil: new Date(now + 24 * 3600 * 1000).toISOString(),
      });
    expect(offerRes.status).toBe(201);
    const offerId = offerRes.body.id as string;

    // Exporter can inspect purchased inventory allocation
    const invRes = await request(service.app)
      .get('/api/v1/offers/inventory')
      .set('Authorization', `Bearer ${expToken}`);
    expect(invRes.status).toBe(200);
    expect(invRes.body.items).toHaveLength(1);
    expect(invRes.body.items[0].totalGrams).toBe(40_000);
    expect(invRes.body.items[0].allocatedGrams).toBe(25_000);
    expect(invRes.body.items[0].unallocatedGrams).toBe(15_000);

    // Publish offer and verify buyer visibility
    await request(service.app)
      .post(`/api/v1/offers/${offerId}/publish`)
      .set('Authorization', `Bearer ${expToken}`)
      .expect(200);

    const buyerList = await request(service.app)
      .get('/api/v1/offers?currency=USD&minQuantityGrams=20000')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(buyerList.status).toBe(200);
    expect(buyerList.body.items).toHaveLength(1);

    // Reserve 10kg and consume it
    const orderId = new mongoose.Types.ObjectId().toString();
    const reserveHeaders = signInternalHeaders({
      method: 'POST',
      path: '/internal/reservations',
      service: 'trading',
      secret: INTERNAL_SECRET,
      correlationId: 'res-test-1',
    });
    const resCreate = await request(service.app)
      .post('/internal/reservations')
      .set(reserveHeaders)
      .send({ resourceType: 'OFFER', resourceId: offerId, orderId, quantityGrams: 10_000 });
    expect(resCreate.status).toBe(201);
    expect(resCreate.body.remainingGrams).toBe(15_000);
    const reservationId = resCreate.body.reservationId as string;

    const consumePath = `/internal/reservations/${reservationId}/consume`;
    const consumeHeaders = signInternalHeaders({
      method: 'POST',
      path: consumePath,
      service: 'trading',
      secret: INTERNAL_SECRET,
      correlationId: 'res-consume-1',
    });
    const resConsume = await request(service.app).post(consumePath).set(consumeHeaders);
    expect(resConsume.status).toBe(200);
    expect(resConsume.body.remainingGrams).toBe(15_000);

    // Buyer filtering for minQuantityGrams=20000 no longer matches (only 15kg remaining)
    const buyerFiltered = await request(service.app)
      .get('/api/v1/offers?minQuantityGrams=20000')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(buyerFiltered.body.items).toHaveLength(0);
  });
});

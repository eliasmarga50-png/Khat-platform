import { generateKeyPairSync } from 'node:crypto';
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  createSupplySchema,
  objectIdSchema,
  signInSchema,
} from '../../packages/contracts/src/index.js';
import {
  OutboxRelay,
  escapeRegex,
  signAccessToken,
  type BaseEnv,
} from '../../packages/platform/src/index.js';
import { createGatewayRouter } from '../../services/gateway/src/routes.js';
import { identityEnvSchema } from '../../services/identity/src/config.js';
import { listingsEnvSchema } from '../../services/listings/src/config.js';
import { notificationsEnvSchema } from '../../services/notifications/src/config.js';
import { paymentsEnvSchema } from '../../services/payments/src/config.js';
import { tradingEnvSchema } from '../../services/trading/src/config.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

describe('Security Hardening: Validation, Isolation, Gateway Guards & Outbox Recovery', () => {
  it('neutralizes regex and NoSQL operator injection payloads at the validation boundary', () => {
    expect(escapeRegex('a.*+?^${}()|[]\\b')).toBe('a\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\b');
    expect(signInSchema.safeParse({ email: { $ne: '' }, password: 'x' }).success).toBe(false);
    expect(objectIdSchema.safeParse({ $gt: '' }).success).toBe(false);
    expect(
      createSupplySchema.safeParse({
        stationId: '507f1f77bcf86cd799439011',
        quantityGrams: -100,
        harvestAt: new Date().toISOString(),
        availableAt: new Date().toISOString(),
        quality: { grade: 'A' },
      }).success,
    ).toBe(false);
  });

  it('enforces distinct database names per microservice for database isolation', () => {
    const base = {
      MONGODB_URI: 'mongodb://127.0.0.1:27017',
      JWT_PUBLIC_KEY: publicKey,
      JWT_PRIVATE_KEY: privateKey,
      INTERNAL_HMAC_SECRET: 'test-internal-hmac-secret-at-least-32-chars',
      IDENTITY_SERVICE_URL: 'http://127.0.0.1:4001',
      LISTINGS_SERVICE_URL: 'http://127.0.0.1:4002',
      TRADING_SERVICE_URL: 'http://127.0.0.1:4003',
      PAYMENTS_SERVICE_URL: 'http://127.0.0.1:4004',
    };
    const dbs = [
      identityEnvSchema.parse(base).MONGODB_DB,
      listingsEnvSchema.parse(base).MONGODB_DB,
      tradingEnvSchema.parse(base).MONGODB_DB,
      paymentsEnvSchema.parse(base).MONGODB_DB,
      notificationsEnvSchema.parse(base).MONGODB_DB,
    ];
    expect(new Set(dbs).size).toBe(5);
  });

  it('strips forged internal headers and enforces role & rate-limit guards at the gateway', async () => {
    const app = express();
    app.use(express.json());
    let authCalls = 0;
    const router = createGatewayRouter({
      env: {
        NODE_ENV: 'test',
        SERVICE_NAME: 'gateway',
        PORT: 4000,
        LOG_LEVEL: 'error',
        MONGODB_TRANSACTIONS: false,
        JWT_PUBLIC_KEY: publicKey,
        JWT_ISSUER: 'khat-trade',
        JWT_AUDIENCE: 'khat-api',
        JWT_ACCESS_TTL_SECONDS: 600,
        REFRESH_TOKEN_TTL_DAYS: 14,
        INTERNAL_HMAC_SECRET: 'test-internal-hmac-secret-at-least-32-chars',
        TRUST_PROXY: 'loopback',
        CORS_ORIGINS: 'http://localhost:5173',
        WEB_APP_URL: 'http://localhost:5173',
        PUBLIC_API_URL: 'http://localhost:4000',
        SERVICE_REQUEST_TIMEOUT_MS: 5000,
        SERVICE_MAX_RETRIES: 0,
        STRICT_STARTUP: true,
        IDENTITY_SERVICE_URL: 'http://127.0.0.1:59991',
        LISTINGS_SERVICE_URL: 'http://127.0.0.1:59992',
        TRADING_SERVICE_URL: 'http://127.0.0.1:59993',
        PAYMENTS_SERVICE_URL: 'http://127.0.0.1:59994',
        NOTIFICATIONS_SERVICE_URL: 'http://127.0.0.1:59995',
        PROXY_TIMEOUT_MS: 2000,
        RATE_LIMIT_WINDOW_MS: 60_000,
        RATE_LIMIT_MAX: 100,
        AUTH_RATE_LIMIT_MAX: 2,
        WRITE_RATE_LIMIT_MAX: 50,
        WEBHOOK_RATE_LIMIT_MAX: 100,
        REQUIRE_REDIS_RATE_LIMIT: false,
      } as BaseEnv & never,
      logger: pino({ level: 'silent' }),
      limiters: {
        auth: (_req, res, next) => {
          authCalls += 1;
          if (authCalls > 2) {
            res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } });
            return;
          }
          next();
        },
        write: (_req, _res, next) => next(),
        webhook: (_req, _res, next) => next(),
      },
    });
    app.use(router);

    // Unauthenticated request to protected route fails 401 even with forged internal headers
    const forged = await request(app)
      .get('/api/v1/admin/users')
      .set('x-internal-service', 'gateway')
      .set('x-user-id', '507f1f77bcf86cd799439011')
      .set('x-user-role', 'ADMIN');
    expect(forged.status).toBe(401);

    // Buyer cannot access admin route (403)
    const buyerToken = signAccessToken(
      { sub: '507f1f77bcf86cd799439011', role: 'BUYER', stationIds: [], tokenVersion: 0 },
      { privateKey, publicKey, issuer: 'khat-trade', audience: 'khat-api', accessTtlSeconds: 600 },
    ).token;
    const forbidden = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(forbidden.status).toBe(403);

    // Auth rate limiter triggers 429 on 3rd attempt
    await request(app).post('/api/v1/auth/sign-in').send({ email: 'a@b.com', password: 'x' });
    await request(app).post('/api/v1/auth/sign-in').send({ email: 'a@b.com', password: 'x' });
    const limited = await request(app)
      .post('/api/v1/auth/sign-in')
      .send({ email: 'a@b.com', password: 'x' });
    expect(limited.status).toBe(429);
  });

  it('moves exhausted outbox events to DEAD_LETTER when publisher fails repeatedly', async () => {
    const updateOne = vi.fn().mockResolvedValue({});
    const mockModel = {
      findOneAndUpdate: vi
        .fn()
        .mockResolvedValueOnce({
          _id: 'evt-1',
          attempts: 4,
          maxAttempts: 5,
          payload: { eventId: 'e1', type: 'payment.succeeded' },
        })
        .mockResolvedValue(null),
      updateOne,
    };
    const publisher = {
      publish: vi.fn().mockRejectedValue(new Error('Redis down')),
      publishDeadLetter: vi.fn().mockResolvedValue(undefined),
    };
    const relay = new OutboxRelay({
      model: mockModel as never,
      publisher,
      logger: pino({ level: 'silent' }),
      batchSize: 10,
      maxAttempts: 4,
    });
    const processed = await relay.runOnce();
    expect(processed).toBe(0);
    expect(publisher.publishDeadLetter).toHaveBeenCalledOnce();
    expect(updateOne).toHaveBeenCalledWith(
      { _id: 'evt-1' },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'DEAD' }),
      }),
    );
  });
});

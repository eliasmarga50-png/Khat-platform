import { generateKeyPairSync } from 'node:crypto';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  hashPassword,
  signInternalHeaders,
  verifyAuditChain,
  type BaseEnv,
} from '../../packages/platform/src/index.js';
import type { IdentityEnv } from '../../services/identity/src/config.js';
import { buildIdentityService, type IdentityService } from '../../services/identity/src/build.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const INTERNAL_SECRET = 'test-internal-hmac-secret-at-least-32-chars';

function testEnv(mongoUri: string): BaseEnv & IdentityEnv {
  return {
    NODE_ENV: 'test',
    SERVICE_NAME: 'identity',
    PORT: 4001,
    LOG_LEVEL: 'error',
    MONGODB_URI: mongoUri,
    MONGODB_DB: 'khat_identity_access_test',
    MONGODB_TRANSACTIONS: false,
    JWT_PRIVATE_KEY: privateKey,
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
    SERVICE_MAX_RETRIES: 1,
    STRICT_STARTUP: true,
    REFRESH_COOKIE_NAME: 'khat_refresh',
    COOKIE_SAME_SITE: 'lax',
    PASSWORD_RESET_TTL_MINUTES: 30,
    MAX_LOGIN_ATTEMPTS: 5,
    LOGIN_LOCK_MINUTES: 15,
    SESSION_ABSOLUTE_DAYS: 30,
    DEV_RETURN_RESET_TOKEN: true,
    ENABLE_OUTBOX_RELAY: false,
  };
}

describe('Identity Roles, Kebele Assignment, Exporter Licenses, Status & Audit', () => {
  let mongod: MongoMemoryServer;
  let service: IdentityService;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    service = await buildIdentityService({ env: testEnv(mongod.getUri()) });
  });

  afterAll(async () => {
    await service?.close();
    await mongod?.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      service.db.models.User.deleteMany({}),
      service.db.models.Station.deleteMany({}),
      service.db.models.License.deleteMany({}),
      service.db.models.RefreshSession.deleteMany({}),
      service.db.audit.deleteMany({}),
      service.db.outbox.deleteMany({}),
    ]);
  });

  async function seedAdminAndSignIn(email = 'admin@khat.test') {
    await service.db.models.User.create({
      email,
      passwordHash: await hashPassword('AdminPassword123'),
      fullName: 'Platform Admin',
      phone: null,
      role: 'ADMIN',
      status: 'ACTIVE',
      stationIds: [],
      exporterVerificationStatus: 'NOT_SUBMITTED',
      passwordChangedAt: new Date(),
    });
    const res = await request(service.app)
      .post('/api/v1/auth/sign-in')
      .send({ email, password: 'AdminPassword123' });
    return {
      token: res.body.accessToken as string,
      id: res.body.user.id as string,
    };
  }

  it('manages kebele stations, farmer representative creation, and deduplicated station assignment', async () => {
    const admin = await seedAdminAndSignIn();

    const stationRes = await request(service.app)
      .post('/api/v1/admin/stations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: 'Aweday Kebele 01',
        kebele: 'Kebele 01',
        woreda: 'Haramaya',
        region: 'Oromia',
      });
    expect(stationRes.status).toBe(201);
    const stationId = stationRes.body.id as string;

    // Create farmer representative with duplicate stationId (should deduplicate cleanly)
    const repRes = await request(service.app)
      .post('/api/v1/admin/users/representatives')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        email: 'rep@khat.test',
        password: 'RepPassword123',
        fullName: 'Kebele Rep',
        stationIds: [stationId, stationId],
      });
    expect(repRes.status).toBe(201);
    expect(repRes.body.role).toBe('FARMER_REP');
    expect(repRes.body.stationIds).toEqual([stationId]);
    expect(repRes.body.stations).toHaveLength(1);

    // Non-admin cannot create station or representative
    const buyerReg = await request(service.app).post('/api/v1/auth/register').send({
      email: 'buyer2@khat.test',
      password: 'BuyerPassword123',
      fullName: 'Buyer Two',
      role: 'BUYER',
    });
    const buyerToken = buyerReg.body.accessToken as string;
    const forbiddenStation = await request(service.app)
      .post('/api/v1/admin/stations')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        name: 'Forbidden',
        kebele: 'K2',
        woreda: 'Haramaya',
        region: 'Oromia',
      });
    expect(forbiddenStation.status).toBe(403);

    // Cannot assign stations to a BUYER
    const assignBuyer = await request(service.app)
      .patch(`/api/v1/admin/users/${buyerReg.body.user.id}/stations`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ stationIds: [stationId] });
    expect(assignBuyer.status).toBe(400);
  });

  it('handles exporter license submission, duplicate pending guard, and admin approval/rejection', async () => {
    const admin = await seedAdminAndSignIn();
    const expReg = await request(service.app).post('/api/v1/auth/register').send({
      email: 'exporter@khat.test',
      password: 'ExporterPass123',
      fullName: 'Licensed Exporter',
      role: 'EXPORTER',
    });
    const expToken = expReg.body.accessToken as string;
    const exporterId = expReg.body.user.id as string;

    const futureDate = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
    const submitRes = await request(service.app)
      .post('/api/v1/exporter-licenses')
      .set('Authorization', `Bearer ${expToken}`)
      .send({
        licenseNumber: 'ETH-EXP-2026-001',
        issuingAuthority: 'Ministry of Trade',
        expiresAt: futureDate,
        documentKeys: ['licenses/doc1.pdf'],
      });
    expect(submitRes.status).toBe(201);
    const licenseId = submitRes.body.id as string;

    // Duplicate pending submission is rejected
    const dupPending = await request(service.app)
      .post('/api/v1/exporter-licenses')
      .set('Authorization', `Bearer ${expToken}`)
      .send({
        licenseNumber: 'ETH-EXP-2026-002',
        issuingAuthority: 'Ministry of Trade',
        expiresAt: futureDate,
      });
    expect(dupPending.status).toBe(409);

    // Admin approves the license
    const approveRes = await request(service.app)
      .post(`/api/v1/admin/exporter-licenses/${licenseId}/review`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ decision: 'APPROVED', reason: 'Verified with Ministry registry' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('APPROVED');

    // Internal context reflects APPROVED status
    const internalPath = `/internal/users/${exporterId}/context`;
    const headers = signInternalHeaders({
      method: 'GET',
      path: internalPath,
      service: 'trading',
      secret: INTERNAL_SECRET,
      correlationId: 'test-corr-1234',
    });
    const ctxRes = await request(service.app).get(internalPath).set(headers);
    expect(ctxRes.status).toBe(200);
    expect(ctxRes.body.exporterVerificationStatus).toBe('APPROVED');

    // Admin license audit history is hash-chain valid
    const auditRes = await request(service.app)
      .get(`/api/v1/admin/exporter-licenses/${licenseId}/audit`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.items).toHaveLength(2);
    expect(
      verifyAuditChain(
        auditRes.body.items.map((item: Record<string, unknown>) => ({
          sequence: item.sequence,
          actorId: item.actorId,
          actorType: item.actorType,
          action: item.action,
          resourceType: item.resourceType,
          resourceId: item.resourceId,
          before: item.before,
          after: item.after,
          reason: item.reason,
          occurredAt: new Date(item.occurredAt as string),
          previousHash: item.previousHash as string,
          hash: item.hash as string,
        })),
      ),
    ).toBe(true);
  });

  it('enforces account status suspension, last-admin protection, and user audit history', async () => {
    const admin = await seedAdminAndSignIn('admin1@khat.test');

    // Cannot suspend self or last active admin
    const selfSuspend = await request(service.app)
      .patch(`/api/v1/admin/users/${admin.id}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'SUSPENDED', reason: 'Self test' });
    expect(selfSuspend.status).toBe(409);

    const buyerReg = await request(service.app).post('/api/v1/auth/register').send({
      email: 'target@khat.test',
      password: 'TargetPassword123',
      fullName: 'Target Buyer',
      role: 'BUYER',
    });
    const buyerToken = buyerReg.body.accessToken as string;
    const buyerId = buyerReg.body.user.id as string;

    const suspendRes = await request(service.app)
      .patch(`/api/v1/admin/users/${buyerId}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'SUSPENDED', reason: 'Compliance investigation' });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.status).toBe('SUSPENDED');

    // Suspended user's existing JWT is immediately rejected
    const meRes = await request(service.app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(meRes.status).toBe(403);

    // Admin can inspect user detail and audit history
    const detailRes = await request(service.app)
      .get(`/api/v1/admin/users/${buyerId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.status).toBe('SUSPENDED');

    const userAuditRes = await request(service.app)
      .get(`/api/v1/admin/users/${buyerId}/audit`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(userAuditRes.status).toBe(200);
    expect(userAuditRes.body.items.length).toBeGreaterThanOrEqual(2);
  });
});

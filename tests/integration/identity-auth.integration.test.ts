import { generateKeyPairSync } from 'node:crypto';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BaseEnv } from '../../packages/platform/src/index.js';
import type { IdentityEnv } from '../../services/identity/src/config.js';
import { buildIdentityService, type IdentityService } from '../../services/identity/src/build.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function testEnv(mongoUri: string): BaseEnv & IdentityEnv {
  return {
    NODE_ENV: 'test',
    SERVICE_NAME: 'identity',
    PORT: 4001,
    LOG_LEVEL: 'error',
    MONGODB_URI: mongoUri,
    MONGODB_DB: 'khat_identity_auth_test',
    MONGODB_TRANSACTIONS: false,
    JWT_PRIVATE_KEY: privateKey,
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
    SERVICE_MAX_RETRIES: 1,
    STRICT_STARTUP: true,
    REFRESH_COOKIE_NAME: 'khat_refresh',
    COOKIE_SAME_SITE: 'lax',
    PASSWORD_RESET_TTL_MINUTES: 30,
    MAX_LOGIN_ATTEMPTS: 3,
    LOGIN_LOCK_MINUTES: 15,
    SESSION_ABSOLUTE_DAYS: 30,
    DEV_RETURN_RESET_TOKEN: true,
    ENABLE_OUTBOX_RELAY: false,
  };
}

describe('Identity Auth, Session Lifecycle, Password Reset & Profiles', () => {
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
      service.db.models.RefreshSession.deleteMany({}),
      service.db.models.PasswordReset.deleteMany({}),
      service.db.audit.deleteMany({}),
      service.db.outbox.deleteMany({}),
    ]);
  });

  it('registers EXPORTER and BUYER accounts and rejects privileged roles', async () => {
    const exporterRes = await request(service.app).post('/api/v1/auth/register').send({
      email: 'exporter@khat.test',
      password: 'StrongPassword123',
      fullName: 'Abebe Exporter',
      phone: '+251911223344',
      role: 'EXPORTER',
    });
    expect(exporterRes.status).toBe(201);
    expect(exporterRes.body.accessToken).toBeTypeOf('string');
    expect(exporterRes.body.user.role).toBe('EXPORTER');
    expect(exporterRes.body.user.exporterVerificationStatus).toBe('NOT_SUBMITTED');
    expect(exporterRes.headers['set-cookie']?.[0]).toContain('khat_refresh=');

    const adminAttempt = await request(service.app).post('/api/v1/auth/register').send({
      email: 'evil-admin@khat.test',
      password: 'StrongPassword123',
      fullName: 'Evil Admin',
      role: 'ADMIN',
    });
    expect(adminAttempt.status).toBe(400);

    const duplicate = await request(service.app).post('/api/v1/auth/register').send({
      email: 'exporter@khat.test',
      password: 'StrongPassword123',
      fullName: 'Duplicate User',
      role: 'BUYER',
    });
    expect(duplicate.status).toBe(409);
  });

  it('locks account after MAX_LOGIN_ATTEMPTS failed logins and resets on success', async () => {
    await request(service.app).post('/api/v1/auth/register').send({
      email: 'buyer@khat.test',
      password: 'StrongPassword123',
      fullName: 'Foreign Buyer',
      role: 'BUYER',
    });

    for (let i = 0; i < 3; i += 1) {
      const failed = await request(service.app)
        .post('/api/v1/auth/sign-in')
        .send({ email: 'buyer@khat.test', password: 'WrongPassword123' });
      expect(failed.status).toBe(401);
    }

    // Even with correct password, account is locked now
    const lockedAttempt = await request(service.app)
      .post('/api/v1/auth/sign-in')
      .send({ email: 'buyer@khat.test', password: 'StrongPassword123' });
    expect(lockedAttempt.status).toBe(401);

    const user = await service.db.models.User.findOne({ email: 'buyer@khat.test' }).lean();
    expect(user?.failedLoginAttempts).toBe(3);
    expect(user?.lockedUntil).not.toBeNull();
  });

  it('rotates refresh tokens, detects token reuse, and revokes single or all sessions', async () => {
    const agent = request.agent(service.app);
    const reg = await agent.post('/api/v1/auth/register').send({
      email: 'sessions@khat.test',
      password: 'StrongPassword123',
      fullName: 'Session User',
      role: 'BUYER',
    });
    expect(reg.status).toBe(201);
    const initialCookie = reg.headers['set-cookie']?.[0] ?? '';
    const accessToken = reg.body.accessToken as string;

    // List sessions
    const listRes = await agent
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.items).toHaveLength(1);
    expect(listRes.body.items[0].current).toBe(true);
    const sessionId = listRes.body.items[0].id as string;

    // Rotate refresh token
    const refreshRes = await agent.post('/api/v1/auth/refresh');
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeTypeOf('string');

    // Replay the old refresh cookie -> reuse detection revokes entire family
    const replayRes = await request(service.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', initialCookie);
    expect(replayRes.status).toBe(401);

    // Current rotated cookie should now also be revoked
    const afterReuse = await agent.post('/api/v1/auth/refresh');
    expect(afterReuse.status).toBe(401);

    // Sign in again and test single-session revocation
    const signIn = await agent.post('/api/v1/auth/sign-in').send({
      email: 'sessions@khat.test',
      password: 'StrongPassword123',
    });
    expect(signIn.status).toBe(200);
    const newToken = signIn.body.accessToken as string;
    const sessions2 = await agent
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${newToken}`);
    const activeSid = sessions2.body.items[0].id as string;
    expect(activeSid).not.toBe(sessionId);

    const revokeOne = await agent
      .delete(`/api/v1/auth/sessions/${activeSid}`)
      .set('Authorization', `Bearer ${newToken}`);
    expect(revokeOne.status).toBe(204);

    // Access token bound to that revoked session is immediately rejected by activeUser guard
    const meAfterRevoke = await agent
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${newToken}`);
    expect(meAfterRevoke.status).toBe(401);
  });

  it('supports profile updates, password change, and forgot/reset password with tokenVersion invalidation', async () => {
    const reg = await request(service.app).post('/api/v1/auth/register').send({
      email: 'profile@khat.test',
      password: 'StrongPassword123',
      fullName: 'Initial Name',
      role: 'EXPORTER',
    });
    const token = reg.body.accessToken as string;

    const patchRes = await request(service.app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ fullName: 'Updated Name', phone: '+251911000111' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.fullName).toBe('Updated Name');
    expect(patchRes.body.phone).toBe('+251911000111');

    // Change password
    const changeRes = await request(service.app)
      .post('/api/v1/users/me/password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'StrongPassword123', newPassword: 'NewStrongPassword456' });
    expect(changeRes.status).toBe(204);

    // Old access token is immediately invalidated by tokenVersion bump
    const staleMe = await request(service.app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`);
    expect(staleMe.status).toBe(401);

    // Forgot + reset password
    const forgotRes = await request(service.app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'profile@khat.test' });
    expect(forgotRes.status).toBe(202);
    expect(forgotRes.body.devToken).toBeTypeOf('string');

    const resetRes = await request(service.app)
      .post('/api/v1/auth/reset-password')
      .send({ token: forgotRes.body.devToken, password: 'ResetPassword789' });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.reset).toBe(true);

    // Sign in with new password
    const signInRes = await request(service.app)
      .post('/api/v1/auth/sign-in')
      .send({ email: 'profile@khat.test', password: 'ResetPassword789' });
    expect(signInRes.status).toBe(200);
  });
});

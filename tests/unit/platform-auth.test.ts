import { generateKeyPairSync } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { PERMISSIONS, Role } from '../../packages/contracts/src/index.js';
import {
  GENESIS_HASH,
  buildAuditEntry,
  hashPassword,
  requireAnyPermission,
  requirePermission,
  requireRoles,
  requireSelfOrRoles,
  signAccessToken,
  signInternalHeaders,
  verifyAccessToken,
  verifyAuditChain,
  verifyInternalRequest,
  verifyPassword,
} from '../../packages/platform/src/index.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const tokenConfig = {
  privateKey,
  publicKey,
  issuer: 'khat-trade',
  audience: 'khat-api',
  accessTtlSeconds: 600,
};

function mockNext(): NextFunction {
  return vi.fn() as unknown as NextFunction;
}

describe('Platform Auth, Passwords, RBAC, and Audit Chain', () => {
  it('signs and verifies RS256 access tokens with role, stations, and tokenVersion', () => {
    const { token, expiresInSeconds } = signAccessToken(
      {
        sub: '507f1f77bcf86cd799439011',
        role: Role.FARMER_REP,
        stationIds: ['507f1f77bcf86cd799439012'],
        tokenVersion: 2,
        sid: '507f1f77bcf86cd799439013',
      },
      tokenConfig,
    );
    expect(expiresInSeconds).toBe(600);
    const claims = verifyAccessToken(token, tokenConfig);
    expect(claims.sub).toBe('507f1f77bcf86cd799439011');
    expect(claims.role).toBe('FARMER_REP');
    expect(claims.stationIds).toEqual(['507f1f77bcf86cd799439012']);
    expect(claims.tokenVersion).toBe(2);
    expect(claims.sid).toBe('507f1f77bcf86cd799439013');
  });

  it('rejects tampered or wrong-audience JWTs', () => {
    const { token } = signAccessToken(
      { sub: '507f1f77bcf86cd799439011', role: Role.BUYER, stationIds: [], tokenVersion: 0 },
      tokenConfig,
    );
    expect(() =>
      verifyAccessToken(token, { ...tokenConfig, audience: 'other-audience' }),
    ).toThrow();
    expect(() => verifyAccessToken(`${token}tampered`, tokenConfig)).toThrow();
  });

  it('hashes and verifies scrypt passwords with NFKC normalization', async () => {
    const hash = await hashPassword('KhatExport2026!');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('KhatExport2026!', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword1!', hash)).toBe(false);
    await expect(hashPassword('short1')).rejects.toThrow();
  });

  it('enforces role, permission, and self-or-role guards', () => {
    const req = {
      auth: { sub: 'user-1', role: Role.EXPORTER, typ: 'access', stationIds: [], tokenVersion: 0 },
      params: { id: 'user-1' },
    } as unknown as Request;
    const res = {} as Response;

    const nextAllowedRole = mockNext();
    requireRoles('EXPORTER', 'ADMIN')(req, res, nextAllowedRole);
    expect(nextAllowedRole).toHaveBeenCalledWith();

    const nextDeniedRole = mockNext();
    requireRoles('ADMIN')(req, res, nextDeniedRole);
    expect(
      (nextDeniedRole as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0],
    ).toMatchObject({
      status: 403,
    });

    const nextPerm = mockNext();
    requirePermission(PERMISSIONS.OFFER_CREATE)(req, res, nextPerm);
    expect(nextPerm).toHaveBeenCalledWith();

    const nextAnyPerm = mockNext();
    requireAnyPermission(PERMISSIONS.ADMIN_USERS, PERMISSIONS.SUPPLY_BROWSE)(req, res, nextAnyPerm);
    expect(nextAnyPerm).toHaveBeenCalledWith();

    const nextSelf = mockNext();
    requireSelfOrRoles('id', Role.ADMIN)(req, res, nextSelf);
    expect(nextSelf).toHaveBeenCalledWith();

    const otherReq = { ...req, params: { id: 'user-2' } } as unknown as Request;
    const nextOtherDenied = mockNext();
    requireSelfOrRoles('id', Role.ADMIN)(otherReq, res, nextOtherDenied);
    expect(
      (nextOtherDenied as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0],
    ).toMatchObject({ status: 403 });
  });

  it('signs and verifies internal HMAC service headers', () => {
    const secret = 'super-secret-internal-hmac-key-32-chars';
    const headers = signInternalHeaders({
      method: 'GET',
      path: '/internal/users/123/context',
      service: 'gateway',
      secret,
      userId: '123',
      role: Role.EXPORTER,
      stationIds: [],
      correlationId: 'corr-12345678',
    });
    const req = {
      method: 'GET',
      originalUrl: '/internal/users/123/context?foo=bar',
      path: '/internal/users/123/context',
      header: (name: string) => headers[name.toLowerCase()],
    } as unknown as Request;
    const verified = verifyInternalRequest(req, secret);
    expect(verified.service).toBe('gateway');
    expect(verified.userId).toBe('123');
    expect(verified.role).toBe('EXPORTER');
  });

  it('builds and verifies tamper-evident audit hash chains', () => {
    const first = buildAuditEntry(
      {
        actorId: '507f1f77bcf86cd799439011',
        actorType: 'USER',
        action: 'USER_REGISTERED',
        resourceType: 'User',
        resourceId: '507f1f77bcf86cd799439011',
        after: { role: 'EXPORTER' },
      },
      { sequence: 0, hash: GENESIS_HASH },
    );
    const second = buildAuditEntry(
      {
        actorId: '507f1f77bcf86cd799439099',
        actorType: 'USER',
        action: 'USER_STATUS_CHANGED',
        resourceType: 'User',
        resourceId: '507f1f77bcf86cd799439011',
        before: { status: 'ACTIVE' },
        after: { status: 'SUSPENDED' },
        reason: 'Compliance hold',
      },
      { sequence: first.sequence, hash: first.hash },
    );
    expect(verifyAuditChain([first, second])).toBe(true);
    expect(verifyAuditChain([first, { ...second, reason: 'Tampered' }])).toBe(false);
  });
});

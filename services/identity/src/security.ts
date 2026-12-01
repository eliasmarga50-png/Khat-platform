import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Connection } from 'mongoose';
import type { Logger } from 'pino';
import {
  generateOpaqueToken,
  hashIp,
  hashOpaqueToken,
  signAccessToken,
  type BaseEnv,
  type TokenSigningConfig,
} from '@khat/platform';
import type { UserDocument, IdentityModels } from './models.js';
import type { IdentityEnv } from './config.js';

export interface AuthRuntime {
  env: BaseEnv & IdentityEnv;
  models: IdentityModels;
  connection: Connection;
  logger: Logger;
}

export function tokenConfig(env: BaseEnv & IdentityEnv): TokenSigningConfig {
  return {
    privateKey: env.JWT_PRIVATE_KEY,
    publicKey: env.JWT_PUBLIC_KEY,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
  };
}

export function refreshCookieOptions(env: BaseEnv & IdentityEnv): {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'lax' | 'strict' | 'none';
  path: string;
  domain?: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    sameSite: env.COOKIE_SAME_SITE,
    path: '/api/v1/auth',
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000,
  };
}

export function setRefreshCookie(res: Response, runtime: AuthRuntime, token: string): void {
  res.cookie(runtime.env.REFRESH_COOKIE_NAME, token, refreshCookieOptions(runtime.env));
}

export function clearRefreshCookie(res: Response, runtime: AuthRuntime): void {
  const options = refreshCookieOptions(runtime.env);
  res.clearCookie(runtime.env.REFRESH_COOKIE_NAME, {
    httpOnly: options.httpOnly,
    secure: options.secure,
    sameSite: options.sameSite,
    path: options.path,
    ...(options.domain ? { domain: options.domain } : {}),
  });
}

export async function createSession(
  runtime: AuthRuntime,
  user: UserDocument,
  req: Request,
): Promise<{ refreshToken: string; sessionId: string }> {
  const refreshToken = generateOpaqueToken();
  const now = new Date();
  const familyExpiresAt = new Date(
    now.getTime() + runtime.env.SESSION_ABSOLUTE_DAYS * 24 * 3600 * 1000,
  );
  const expiresAt = new Date(
    Math.min(
      now.getTime() + runtime.env.REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000,
      familyExpiresAt.getTime(),
    ),
  );
  const session = await runtime.models.RefreshSession.create({
    userId: user._id,
    tokenHash: hashOpaqueToken(refreshToken),
    familyId: randomUUID(),
    familyExpiresAt,
    expiresAt,
    lastUsedAt: now,
    ipHash: hashIp(req.ip),
    userAgent: req.header('user-agent')?.slice(0, 300) ?? null,
  });
  return { refreshToken, sessionId: session._id.toString() };
}

export function issueAccessToken(
  runtime: AuthRuntime,
  user: UserDocument,
  sessionId?: string,
): { token: string; expiresInSeconds: number } {
  return signAccessToken(
    {
      sub: user._id.toString(),
      role: user.role,
      stationIds: user.stationIds.map((id) => id.toString()),
      tokenVersion: user.tokenVersion,
      ...(sessionId ? { sid: sessionId } : {}),
    },
    tokenConfig(runtime.env),
  );
}

export async function revokeAllSessions(
  runtime: AuthRuntime,
  userId: string,
  reason: string,
): Promise<void> {
  await runtime.models.RefreshSession.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  runtime.logger.info({ userId, reason }, 'all refresh sessions revoked');
}

export async function revokeFamily(runtime: AuthRuntime, familyId: string): Promise<void> {
  await runtime.models.RefreshSession.updateMany(
    { familyId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
}

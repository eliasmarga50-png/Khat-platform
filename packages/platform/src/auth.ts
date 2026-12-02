import { createHmac, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import type { NextFunction, Request, Response } from 'express';
import { roleSchema, type Permission, type Role, hasPermission } from '@khat/contracts';
import { AppError } from './errors.js';
import { getCorrelationId } from './context.js';

export const accessTokenPayloadSchema = z.object({
  sub: z.string().min(1),
  role: roleSchema,
  typ: z.literal('access'),
  stationIds: z.array(z.string()).default([]),
  tokenVersion: z.number().int().min(0),
  sid: z.string().optional(),
  iss: z.string().optional(),
  aud: z.union([z.string(), z.array(z.string())]).optional(),
  exp: z.number().int().optional(),
  iat: z.number().int().optional(),
});
export type AccessTokenClaims = z.infer<typeof accessTokenPayloadSchema>;

export interface TokenSigningConfig {
  privateKey?: string;
  publicKey?: string;
  issuer: string;
  audience: string;
  accessTtlSeconds: number;
}

function requireKey(key: string | undefined, name: string): string {
  if (!key) throw new Error(`${name} is not configured`);
  return key;
}

export function signAccessToken(
  input: Pick<AccessTokenClaims, 'sub' | 'role' | 'stationIds' | 'tokenVersion'> & {
    sid?: string;
  },
  config: TokenSigningConfig,
): { token: string; expiresInSeconds: number } {
  const token = jwt.sign(
    {
      role: input.role,
      typ: 'access',
      stationIds: input.stationIds,
      tokenVersion: input.tokenVersion,
      ...(input.sid ? { sid: input.sid } : {}),
    },
    requireKey(config.privateKey, 'JWT_PRIVATE_KEY'),
    {
      algorithm: 'RS256',
      subject: input.sub,
      issuer: config.issuer,
      audience: config.audience,
      expiresIn: config.accessTtlSeconds,
    },
  );
  return { token, expiresInSeconds: config.accessTtlSeconds };
}

export function verifyAccessToken(token: string, config: TokenSigningConfig): AccessTokenClaims {
  try {
    const decoded = jwt.verify(token, requireKey(config.publicKey, 'JWT_PUBLIC_KEY'), {
      algorithms: ['RS256'],
      issuer: config.issuer,
      audience: config.audience,
    });
    if (typeof decoded === 'string') throw new Error('Unexpected token payload');
    const parsed = accessTokenPayloadSchema.safeParse(decoded);
    if (!parsed.success || parsed.data.typ !== 'access') {
      throw new Error('Invalid access token claims');
    }
    return parsed.data;
  } catch {
    throw AppError.unauthenticated('Invalid or expired access token');
  }
}

export function bearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
  return token;
}

export function authenticate(config: TokenSigningConfig) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = bearerToken(req);
    if (!token) return next(AppError.unauthenticated());
    const claims = verifyAccessToken(token, config);
    if (req.header('x-internal-service')) {
      try {
        const trusted = verifyInternalRequest(req);
        if (trusted.userId && trusted.userId !== claims.sub) {
          return next(AppError.unauthenticated('Gateway identity mismatch'));
        }
      } catch {
        return next(AppError.unauthenticated('Untrusted gateway request'));
      }
    }
    req.auth = claims;
    next();
  };
}

export function requireRoles(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(AppError.unauthenticated());
    if (!roles.includes(req.auth.role)) return next(AppError.forbidden());
    next();
  };
}

export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(AppError.unauthenticated());
    if (!hasPermission(req.auth.role, permission)) return next(AppError.forbidden());
    next();
  };
}

export function requireAnyPermission(...permissions: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(AppError.unauthenticated());
    if (!permissions.some((permission) => hasPermission(req.auth!.role, permission))) {
      return next(AppError.forbidden());
    }
    next();
  };
}

export function requireSelfOrRoles(paramName = 'id', ...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(AppError.unauthenticated());
    const targetId = req.params[paramName];
    if (targetId && req.auth.sub === targetId) return next();
    if (roles.includes(req.auth.role)) return next();
    return next(AppError.forbidden());
  };
}

export interface InternalIdentity {
  service: string;
  userId?: string;
  role?: Role;
  stationIds: string[];
  correlationId: string;
}

const INTERNAL_MAX_SKEW_MS = 90_000;

function internalPayload(
  method: string,
  path: string,
  timestamp: string,
  service: string,
  userId: string,
  role: string,
  stationIds: string,
  correlationId: string,
): string {
  return JSON.stringify([
    method.toUpperCase(),
    path,
    timestamp,
    service,
    userId,
    role,
    stationIds,
    correlationId,
  ]);
}

export function signInternalHeaders(input: {
  method: string;
  path: string;
  service: string;
  secret: string;
  userId?: string;
  role?: Role;
  stationIds?: string[];
  correlationId?: string;
  timestamp?: number;
}): Record<string, string> {
  const timestamp = String(input.timestamp ?? Date.now());
  const userId = input.userId ?? '';
  const role = input.role ?? '';
  const stationIds = (input.stationIds ?? []).join(',');
  const correlationId = input.correlationId ?? getCorrelationId();
  const signature = createHmac('sha256', input.secret)
    .update(
      internalPayload(
        input.method,
        input.path,
        timestamp,
        input.service,
        userId,
        role,
        stationIds,
        correlationId,
      ),
    )
    .digest('base64url');
  return {
    'x-internal-service': input.service,
    'x-internal-timestamp': timestamp,
    'x-internal-signature': signature,
    'x-correlation-id': correlationId,
    ...(userId ? { 'x-user-id': userId } : {}),
    ...(role ? { 'x-user-role': role } : {}),
    ...(stationIds ? { 'x-user-stations': stationIds } : {}),
  };
}

export function verifyInternalRequest(req: Request, secret?: string): InternalIdentity {
  const configuredSecret = secret ?? process.env.INTERNAL_HMAC_SECRET;
  if (!configuredSecret) throw AppError.unauthenticated('Internal authentication unavailable');
  const service = req.header('x-internal-service');
  const timestamp = req.header('x-internal-timestamp');
  const signature = req.header('x-internal-signature');
  if (!service || !timestamp || !signature) throw AppError.unauthenticated();
  const timestampMs = Number(timestamp);
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > INTERNAL_MAX_SKEW_MS) {
    throw AppError.unauthenticated('Stale internal request');
  }
  const userId = req.header('x-user-id') ?? '';
  const role = req.header('x-user-role') ?? '';
  const stationIds = req.header('x-user-stations') ?? '';
  const correlationId = req.header('x-correlation-id') ?? '';
  const path = req.originalUrl.split('?')[0] ?? req.path;
  const expected = createHmac('sha256', configuredSecret)
    .update(
      internalPayload(
        req.method,
        path,
        timestamp,
        service,
        userId,
        role,
        stationIds,
        correlationId,
      ),
    )
    .digest('base64url');
  const provided = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (provided.length !== expectedBuffer.length || !timingSafeEqual(provided, expectedBuffer)) {
    throw AppError.unauthenticated('Invalid internal signature');
  }
  return {
    service,
    ...(userId ? { userId } : {}),
    ...(role ? { role: role as Role } : {}),
    stationIds: stationIds ? stationIds.split(',') : [],
    correlationId,
  };
}

export function requireInternal() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.internal = verifyInternalRequest(req);
      next();
    } catch (error) {
      next(error);
    }
  };
}

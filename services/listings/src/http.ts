import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import type { ClientSession } from 'mongoose';
import {
  AppError,
  appendAudit,
  authenticate,
  requireRoles,
  type BaseEnv,
  type ServiceClient,
  type StorageAdapter,
} from '@khat/platform';
import type { ListingsEnv } from './config.js';
import type { ListingsDb } from './db.js';

export interface ListingsRuntime {
  env: BaseEnv & ListingsEnv;
  logger: Logger;
  db: ListingsDb;
  storage: StorageAdapter;
  identity: ServiceClient;
  trading: ServiceClient;
}

export function authMiddleware(runtime: ListingsRuntime) {
  return authenticate({
    publicKey: runtime.env.JWT_PUBLIC_KEY,
    issuer: runtime.env.JWT_ISSUER,
    audience: runtime.env.JWT_AUDIENCE,
    accessTtlSeconds: runtime.env.JWT_ACCESS_TTL_SECONDS,
  });
}

export const repOnly = requireRoles('FARMER_REP');
export const exporterOnly = requireRoles('EXPORTER');

export async function audit(
  runtime: ListingsRuntime,
  input: {
    actorId: string | null;
    actorType?: 'USER' | 'SYSTEM' | 'SERVICE';
    action: string;
    resourceType: string;
    resourceId: string;
    before?: unknown;
    after?: unknown;
    reason?: string | null;
  },
  session: ClientSession | null,
): Promise<void> {
  await appendAudit(
    runtime.db.audit,
    {
      actorId: input.actorId,
      actorType: input.actorType ?? 'USER',
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      before: input.before,
      after: input.after,
      reason: input.reason ?? null,
    },
    session,
  );
}

export function uploadErrorMiddleware(
  error: unknown,
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const candidate = error as { code?: string; message?: string };
  if (candidate?.code === 'LIMIT_FILE_SIZE') {
    return next(new AppError(413, 'PAYLOAD_TOO_LARGE', 'Photo exceeds the upload size limit'));
  }
  if (candidate?.code === 'LIMIT_FILE_COUNT' || candidate?.code === 'LIMIT_UNEXPECTED_FILE') {
    return next(AppError.badRequest('Upload one photo per request using the "photo" field'));
  }
  next(error);
}

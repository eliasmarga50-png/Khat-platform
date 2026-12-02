import mongoose, { type Connection, type Model } from 'mongoose';
import type { NextFunction, Request, Response } from 'express';
import { AppError, ErrorCode } from './errors.js';
import { canonicalJson, sha256 } from './audit.js';

export interface IdempotencyDocument {
  scope: string;
  key: string;
  actorId: string;
  requestHash: string;
  status: 'PROCESSING' | 'COMPLETED';
  responseStatus: number | null;
  responseBody: unknown;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const idempotencySchema = new mongoose.Schema<IdempotencyDocument>(
  {
    scope: { type: String, required: true },
    key: { type: String, required: true },
    actorId: { type: String, required: true },
    requestHash: { type: String, required: true },
    status: { type: String, enum: ['PROCESSING', 'COMPLETED'], required: true },
    responseStatus: { type: Number, default: null },
    responseBody: { type: mongoose.Schema.Types.Mixed, default: null },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'idempotency_records', timestamps: true },
);
idempotencySchema.index({ scope: 1, key: 1, actorId: 1 }, { unique: true });
idempotencySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type IdempotencyModel = Model<IdempotencyDocument>;

export function createIdempotencyModel(connection: Connection): IdempotencyModel {
  return (
    (connection.models.IdempotencyRecord as IdempotencyModel) ??
    connection.model<IdempotencyDocument>('IdempotencyRecord', idempotencySchema)
  );
}

const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export interface IdempotencyOptions {
  model: IdempotencyModel;
  required?: boolean;
  ttlHours?: number;
}

/**
 * Store-and-replay idempotency for unsafe HTTP requests. The key is scoped to
 * actor + route pattern so it cannot be reused across resources.
 */
export function idempotency(options: IdempotencyOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    const key = req.header('idempotency-key');
    if (!key) {
      if (options.required) {
        return next(
          new AppError(400, ErrorCode.IDEMPOTENCY_REQUIRED, 'Idempotency-Key header is required'),
        );
      }
      return next();
    }
    if (!KEY_PATTERN.test(key)) {
      return next(AppError.badRequest('Idempotency-Key must be 8-128 safe characters'));
    }
    if (!req.auth) return next(AppError.unauthenticated());
    const scope = `${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`;
    const actorId = req.auth.sub;
    const requestHash = sha256(canonicalJson({ body: req.body ?? null, query: req.query ?? null }));
    const expiresAt = new Date(Date.now() + (options.ttlHours ?? 24) * 3_600_000);
    let record;
    try {
      record = await options.model.create({
        scope,
        key,
        actorId,
        requestHash,
        status: 'PROCESSING',
        expiresAt,
      });
    } catch (error) {
      const candidate = error as { code?: number };
      if (candidate.code !== 11000) return next(error);
      const existing = await options.model.findOne({ scope, key, actorId }).lean();
      if (!existing) return next(AppError.conflict('Request is already being processed'));
      if (existing.requestHash !== requestHash) {
        return next(AppError.conflict('Idempotency key was already used for a different request'));
      }
      if (existing.status === 'PROCESSING') {
        res.setHeader('retry-after', '2');
        return next(
          new AppError(
            409,
            ErrorCode.IDEMPOTENCY_IN_PROGRESS,
            'Request is already being processed',
            {
              retryable: true,
            },
          ),
        );
      }
      res.setHeader('idempotent-replayed', 'true');
      res.status(existing.responseStatus ?? 200).json(existing.responseBody);
      return;
    }

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      void (async () => {
        try {
          if (res.statusCode >= 500) {
            await options.model.deleteOne({ _id: record._id });
          } else {
            await options.model.updateOne(
              { _id: record._id },
              {
                $set: {
                  status: 'COMPLETED',
                  responseStatus: res.statusCode,
                  responseBody: body,
                },
              },
            );
          }
        } finally {
          originalJson(body);
        }
      })().catch(() => {
        if (!res.headersSent) originalJson(body);
      });
      return res;
    }) as typeof res.json;
    next();
  };
}

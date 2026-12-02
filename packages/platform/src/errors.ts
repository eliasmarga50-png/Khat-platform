import { z } from 'zod';
import type { NextFunction, Request, Response } from 'express';
import { getCorrelationId } from './context.js';
import type { Logger } from 'pino';

export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  IDEMPOTENCY_REQUIRED: 'IDEMPOTENCY_REQUIRED',
  IDEMPOTENCY_IN_PROGRESS: 'IDEMPOTENCY_IN_PROGRESS',
  RATE_LIMITED: 'RATE_LIMITED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  INSUFFICIENT_QUANTITY: 'INSUFFICIENT_QUANTITY',
  RESOURCE_EXPIRED: 'RESOURCE_EXPIRED',
  EXPORTER_NOT_VERIFIED: 'EXPORTER_NOT_VERIFIED',
  PAYMENT_NOT_SUPPORTED: 'PAYMENT_NOT_SUPPORTED',
  PAYMENT_VERIFICATION_FAILED: 'PAYMENT_VERIFICATION_FAILED',
  PROVIDER_UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  DEPENDENCY_UNAVAILABLE: 'DEPENDENCY_UNAVAILABLE',
  REQUEST_TIMEOUT: 'REQUEST_TIMEOUT',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode | string;
  readonly details?: unknown;
  readonly retryable: boolean;
  readonly expose: boolean;

  constructor(
    status: number,
    code: ErrorCode | string,
    message: string,
    options: { details?: unknown; retryable?: boolean; expose?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.retryable = options.retryable ?? status >= 500;
    this.expose = options.expose ?? status < 500;
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError(400, ErrorCode.VALIDATION_FAILED, message, { details });
  }
  static unauthenticated(message = 'Authentication required'): AppError {
    return new AppError(401, ErrorCode.UNAUTHENTICATED, message);
  }
  static forbidden(message = 'Not permitted'): AppError {
    return new AppError(403, ErrorCode.FORBIDDEN, message);
  }
  static notFound(message = 'Resource not found'): AppError {
    return new AppError(404, ErrorCode.NOT_FOUND, message);
  }
  static conflict(message: string, code: ErrorCode | string = ErrorCode.CONFLICT): AppError {
    return new AppError(409, code, message);
  }
  static invalidTransition(message: string, details?: unknown): AppError {
    return new AppError(409, ErrorCode.INVALID_STATE_TRANSITION, message, { details });
  }
  static internal(message = 'Internal server error', cause?: unknown): AppError {
    return new AppError(500, ErrorCode.INTERNAL_ERROR, message, { cause });
  }
  static dependency(message: string, cause?: unknown): AppError {
    return new AppError(503, ErrorCode.DEPENDENCY_UNAVAILABLE, message, {
      retryable: true,
      cause,
    });
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function normaliseError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof z.ZodError) {
    return AppError.badRequest('Request validation failed', err.flatten());
  }
  if (err instanceof Error) {
    const candidate = err as Error & {
      status?: number;
      statusCode?: number;
      type?: string;
      code?: string | number;
      keyValue?: Record<string, unknown>;
    };
    if (candidate.type === 'entity.too.large' || candidate.status === 413) {
      return new AppError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'Request payload is too large');
    }
    if (candidate.type === 'entity.parse.failed') {
      return AppError.badRequest('Malformed JSON body');
    }
    if (candidate.status === 429) {
      return new AppError(429, ErrorCode.RATE_LIMITED, 'Too many requests');
    }
    if (candidate.code === 11000) {
      return AppError.conflict('A record with that unique value already exists');
    }
    if (candidate.name === 'ValidationError') {
      return AppError.badRequest('Persistence validation failed');
    }
    if (candidate.name === 'CastError') {
      return AppError.badRequest('Invalid identifier or value');
    }
  }
  return AppError.internal();
}

export interface ErrorHandlerDeps {
  logger: Logger;
  nodeEnv: string;
  reportError?: (error: Error, meta: Record<string, unknown>) => void;
}

export function errorHandler(deps: ErrorHandlerDeps) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const appError = normaliseError(err);
    const correlationId = getCorrelationId();
    const logPayload = {
      err,
      correlationId,
      method: req.method,
      path: req.path,
      statusCode: appError.status,
      code: appError.code,
    };
    if (appError.status >= 500) {
      deps.logger.error(logPayload, 'request failed');
      deps.reportError?.(appError, {
        correlationId,
        method: req.method,
        path: req.path,
        code: appError.code,
      });
    } else {
      deps.logger.warn(
        {
          correlationId,
          method: req.method,
          path: req.path,
          statusCode: appError.status,
          code: appError.code,
        },
        'request rejected',
      );
    }
    if (res.headersSent) return;
    const message =
      appError.status >= 500 && deps.nodeEnv === 'production'
        ? 'Internal server error'
        : appError.message;
    res.status(appError.status).json({
      error: {
        code: appError.code,
        message,
        ...(appError.details !== undefined ? { details: appError.details } : {}),
        correlationId,
        retryable: appError.retryable,
      },
    });
  };
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(AppError.notFound(`No route for ${req.method} ${req.path}`));
}

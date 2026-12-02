import { z } from 'zod';
import type { Role } from '@khat/contracts';
import { AppError, ErrorCode } from './errors.js';
import { signInternalHeaders } from './auth.js';
import { getCorrelationId } from './context.js';
import { sleep } from './server.js';

export interface ServiceClientConfig {
  serviceName: string;
  internalSecret: string;
  timeoutMs: number;
  maxRetries: number;
}

export interface ServiceCallOptions<T> {
  baseUrl: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  userId?: string;
  role?: Role;
  stationIds?: string[];
  idempotencyKey?: string;
  schema?: z.ZodType<T>;
  actor?: { service: string };
}

export class ServiceClient {
  constructor(private readonly config: ServiceClientConfig) {}

  async request<T>(options: ServiceCallOptions<T>): Promise<T> {
    const service = options.actor?.service ?? this.config.serviceName;
    const correlationId = getCorrelationId();
    const headers = signInternalHeaders({
      method: options.method,
      path: options.path,
      service,
      secret: this.config.internalSecret,
      ...(options.userId ? { userId: options.userId } : {}),
      ...(options.role ? { role: options.role } : {}),
      ...(options.stationIds ? { stationIds: options.stationIds } : {}),
      correlationId,
    });
    const retryable = options.method === 'GET' || Boolean(options.idempotencyKey);
    const maxAttempts = retryable ? this.config.maxRetries + 1 : 1;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await fetch(`${options.baseUrl.replace(/\/$/, '')}${options.path}`, {
          method: options.method,
          headers: {
            ...headers,
            ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
            ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}),
          },
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          signal: AbortSignal.timeout(this.config.timeoutMs),
        });
        const text = await response.text();
        const payload = text ? (JSON.parse(text) as unknown) : null;
        if (!response.ok) {
          const apiError = payload as {
            error?: { code?: string; message?: string; correlationId?: string };
          } | null;
          const error = new AppError(
            response.status >= 500 ? 503 : response.status,
            apiError?.error?.code ?? ErrorCode.DEPENDENCY_UNAVAILABLE,
            apiError?.error?.message ?? 'Downstream service request failed',
            { retryable: response.status >= 500 || response.status === 429, cause: payload },
          );
          if (response.status < 500 && response.status !== 429) throw error;
          lastError = error;
        } else {
          return options.schema ? options.schema.parse(payload) : (payload as T);
        }
      } catch (error) {
        if (error instanceof AppError && !error.retryable) throw error;
        if (error instanceof z.ZodError)
          throw AppError.dependency('Downstream contract validation failed', error);
        lastError = error;
      }
      if (attempt < maxAttempts) {
        await sleep(150 * 2 ** (attempt - 1) + Math.floor(Math.random() * 100));
      }
    }
    throw AppError.dependency('Downstream service unavailable', lastError);
  }
}

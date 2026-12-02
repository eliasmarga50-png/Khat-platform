import { Router, type Express, type Response } from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import RedisStore from 'rate-limit-redis';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import {
  ErrorCode,
  createLogger,
  createServiceApp,
  loadConfig,
  type BaseEnv,
  type ServiceMetrics,
} from '@khat/platform';
import { gatewayEnvSchema, type GatewayEnv } from './config.js';
import { createGatewayRouter, type ServiceName } from './routes.js';

export interface GatewayService {
  app: Express;
  env: BaseEnv & GatewayEnv;
  logger: Logger;
  metrics: ServiceMetrics;
  close: () => Promise<void>;
}

function limiterResponse(_req: unknown, res: Response): void {
  res.status(429).json({
    error: {
      code: ErrorCode.RATE_LIMITED,
      message: 'Too many requests. Try again later.',
      correlationId: String(res.getHeader('x-correlation-id') ?? 'rate-limited'),
      retryable: true,
    },
  });
}

export async function buildGatewayService(
  overrides: { env?: BaseEnv & GatewayEnv; logger?: Logger } = {},
): Promise<GatewayService> {
  const loaded = overrides.env
    ? {
        env: overrides.env,
        corsOrigins: overrides.env.CORS_ORIGINS.split(',').map((v) => v.trim()),
      }
    : loadConfig('gateway', gatewayEnvSchema);
  const env = loaded.env as BaseEnv & GatewayEnv;
  const logger =
    overrides.logger ??
    createLogger({ serviceName: 'gateway', level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV });

  let redis: Redis | undefined;
  if (env.REDIS_URL) {
    redis = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      connectTimeout: 5000,
    });
    redis.on('error', (error) => logger.error({ err: error }, 'gateway redis error'));
  } else if (env.REQUIRE_REDIS_RATE_LIMIT) {
    throw new Error('REQUIRE_REDIS_RATE_LIMIT is set but REDIS_URL is missing');
  } else if (env.NODE_ENV === 'production') {
    logger.warn('REDIS_URL is unset; rate limits are per-process and not globally enforced');
  }

  const store = () =>
    redis
      ? new RedisStore({
          prefix: 'khat:ratelimit:',
          sendCommand: (...args: string[]) =>
            redis!.call(args[0]!, ...args.slice(1)) as unknown as Promise<never>,
        })
      : undefined;

  const common = {
    standardHeaders: 'draft-7' as const,
    legacyHeaders: false,
    passOnStoreError: true,
    handler: limiterResponse,
  };
  const globalLimiter = rateLimit({
    ...common,
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.RATE_LIMIT_MAX,
    ...(store() ? { store: store() } : {}),
  });
  const authLimiter = rateLimit({
    ...common,
    windowMs: 15 * 60_000,
    limit: env.AUTH_RATE_LIMIT_MAX,
    ...(store() ? { store: store() } : {}),
  });
  const writeLimiter = rateLimit({
    ...common,
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.WRITE_RATE_LIMIT_MAX,
    keyGenerator: (req) =>
      req.auth?.sub ? `user:${req.auth.sub}` : `ip:${ipKeyGenerator(req.ip ?? '0.0.0.0')}`,
    ...(store() ? { store: store() } : {}),
  });
  const webhookLimiter = rateLimit({
    ...common,
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.RATE_LIMIT_MAX,
    ...(store() ? { store: store() } : {}),
  });

  const apiRouter = Router();
  apiRouter.use('/api/v1', globalLimiter);
  apiRouter.use(
    createGatewayRouter({
      env,
      logger,
      limiters: {
        auth: authLimiter,
        write: writeLimiter,
        webhook: webhookLimiter,
      },
    }),
  );

  const checkService = async (name: ServiceName, url: string): Promise<boolean> => {
    try {
      const response = await fetch(`${url.replace(/\/$/, '')}/health/live`, {
        signal: AbortSignal.timeout(1500),
      });
      return response.ok;
    } catch {
      logger.warn({ service: name }, 'gateway readiness check failed');
      return false;
    }
  };
  const serviceUrls: Record<ServiceName, string> = {
    identity: env.IDENTITY_SERVICE_URL,
    listings: env.LISTINGS_SERVICE_URL,
    trading: env.TRADING_SERVICE_URL,
    payments: env.PAYMENTS_SERVICE_URL,
    notifications: env.NOTIFICATIONS_SERVICE_URL,
  };

  const { app, metrics } = createServiceApp({
    env,
    logger,
    corsOrigins: loaded.corsOrigins,
    routes: apiRouter,
    maxRequestBytes: env.MAX_UPLOAD_BYTES,
    rawBodyMatcher: (path) => path.startsWith('/api/v1/payments/webhooks/'),
    readiness: [
      ...Object.entries(serviceUrls).map(([name, url]) => ({
        name: `service:${name}`,
        check: () => checkService(name as ServiceName, url),
      })),
      ...(redis
        ? [
            {
              name: 'redis',
              check: async () => (await redis!.ping()) === 'PONG',
            },
          ]
        : []),
    ],
  });

  return {
    app,
    env,
    logger,
    metrics,
    close: async () => {
      if (redis) await redis.quit().catch(() => redis.disconnect());
    },
  };
}

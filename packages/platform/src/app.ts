import express, { type Express, type Request, type Router } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import { pinoHttp } from 'pino-http';
import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { BaseEnv } from './config.js';
import { requestContext } from './context.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { createMetrics, metricsMiddleware, type ServiceMetrics } from './metrics.js';
import './types.js';

export interface ReadinessCheck {
  name: string;
  check: () => Promise<boolean>;
}

export interface AppOptions {
  env: BaseEnv;
  logger: Logger;
  corsOrigins: string[];
  routes: Router;
  readiness?: ReadinessCheck[];
  rawBodyMatcher?: (path: string) => boolean;
  maxJsonBytes?: number;
  maxRequestBytes?: number;
  metrics?: ServiceMetrics;
}

const CORRELATION_PATTERN = /^[a-zA-Z0-9_.:-]{8,128}$/;

function correlationMiddleware(logger: Logger) {
  return (req: Request, res: express.Response, next: express.NextFunction): void => {
    const supplied = req.header('x-correlation-id');
    const correlationId = supplied && CORRELATION_PATTERN.test(supplied) ? supplied : randomUUID();
    res.setHeader('x-correlation-id', correlationId);
    const context = { correlationId, serviceName: logger.bindings().service as string };
    requestContext.run(context, () => next());
  };
}

function requestSizeGuard(maxBytes: number) {
  return (req: Request, _res: express.Response, next: express.NextFunction): void => {
    const length = Number(req.header('content-length') ?? 0);
    if (Number.isFinite(length) && length > maxBytes) {
      const error = new Error('Request payload too large') as Error & {
        status: number;
        type: string;
      };
      error.status = 413;
      error.type = 'entity.too.large';
      return next(error);
    }
    next();
  };
}

function metricsRoute(metrics: ServiceMetrics, token?: string) {
  return async (req: Request, res: express.Response): Promise<void> => {
    if (token) {
      const authorization = req.header('authorization');
      if (authorization !== `Bearer ${token}`) {
        res
          .status(401)
          .json({
            error: {
              code: 'UNAUTHENTICATED',
              message: 'Metrics token required',
              correlationId: 'metrics',
            },
          });
        return;
      }
    }
    res.setHeader('content-type', metrics.registry.contentType);
    res.send(await metrics.registry.metrics());
  };
}

function healthRoute(name: string, readiness: ReadinessCheck[]) {
  return async (_req: Request, res: express.Response): Promise<void> => {
    const results = await Promise.all(
      readiness.map(async (entry) => {
        try {
          const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000));
          const ok = await Promise.race([entry.check(), timeout]);
          return { name: entry.name, ok };
        } catch {
          return { name: entry.name, ok: false };
        }
      }),
    );
    const healthy = results.every((result) => result.ok);
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      service: name,
      checks: results,
      timestamp: new Date().toISOString(),
    });
  };
}

export function createServiceApp(options: AppOptions): { app: Express; metrics: ServiceMetrics } {
  const { env, logger, routes } = options;
  const metrics = options.metrics ?? createMetrics(env.SERVICE_NAME);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(correlationMiddleware(logger));
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => String(res.getHeader('x-correlation-id')),
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      serializers: {
        req: (req) => ({ method: req.method, url: req.url, id: req.id }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url?.startsWith('/health') === true },
    }),
  );
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || options.corsOrigins.includes(origin)) return callback(null, true);
        callback(new Error('Origin not allowed'));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'authorization',
        'content-type',
        'idempotency-key',
        'x-correlation-id',
        'x-requested-with',
      ],
      exposedHeaders: ['x-correlation-id', 'retry-after'],
      maxAge: 600,
    }),
  );
  app.use(compression());
  app.use(requestSizeGuard(options.maxRequestBytes ?? 6_000_000));
  app.use(metricsMiddleware(metrics));

  app.get('/health/live', (_req, res) => {
    res
      .status(200)
      .json({ status: 'ok', service: env.SERVICE_NAME, uptimeSeconds: process.uptime() });
  });
  app.get('/health/ready', healthRoute(env.SERVICE_NAME, options.readiness ?? []));
  app.get('/health', healthRoute(env.SERVICE_NAME, options.readiness ?? []));
  app.get('/metrics', metricsRoute(metrics, env.METRICS_TOKEN));

  if (options.rawBodyMatcher) {
    app.use((req, res, next) => {
      if (!options.rawBodyMatcher!(req.path)) return next();
      express.raw({
        type: ['application/json', 'application/*+json'],
        limit: options.maxJsonBytes ?? 1_000_000,
      })(req, res, next);
    });
  }
  app.use(
    express.json({
      limit: options.maxJsonBytes ?? 1_000_000,
      type: ['application/json', 'application/*+json'],
    }),
  );
  app.use(express.urlencoded({ extended: false, limit: options.maxJsonBytes ?? 1_000_000 }));

  app.use(routes);
  app.use(notFoundHandler);
  app.use(
    errorHandler({
      logger,
      nodeEnv: env.NODE_ENV,
      reportError: (error, meta) => {
        if (!env.ERROR_REPORTING_WEBHOOK_URL) return;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2000);
        timeout.unref();
        void fetch(env.ERROR_REPORTING_WEBHOOK_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            service: env.SERVICE_NAME,
            error: {
              name: error.name,
              message: error.message,
              stack: env.NODE_ENV === 'development' ? error.stack : undefined,
            },
            ...meta,
          }),
          signal: controller.signal,
        })
          .catch(() => undefined)
          .finally(() => clearTimeout(timeout));
      },
    }),
  );
  return { app, metrics };
}

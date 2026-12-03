import type { Express } from 'express';
import type { Logger } from 'pino';
import {
  OutboxRelay,
  RedisEventBus,
  ServiceClient,
  createLogger,
  createServiceApp,
  loadConfig,
  mongoReadiness,
  type BaseEnv,
  type ServiceMetrics,
} from '@khat/platform';
import { paymentsEnvSchema, type PaymentsEnv } from './config.js';
import { connectPaymentsDb, type PaymentsDb } from './db.js';
import { createProviderRegistry } from './providers/index.js';
import { createPaymentsRouter } from './router.js';

export interface PaymentsService {
  app: Express;
  env: BaseEnv & PaymentsEnv;
  logger: Logger;
  db: PaymentsDb;
  metrics: ServiceMetrics;
  close: () => Promise<void>;
}

export async function buildPaymentsService(
  overrides: { env?: BaseEnv & PaymentsEnv; logger?: Logger; db?: PaymentsDb } = {},
): Promise<PaymentsService> {
  const loaded = overrides.env
    ? {
        env: overrides.env,
        corsOrigins: overrides.env.CORS_ORIGINS.split(',').map((v) => v.trim()),
      }
    : loadConfig('payments', paymentsEnvSchema);
  const env = loaded.env as BaseEnv & PaymentsEnv;
  const logger =
    overrides.logger ??
    createLogger({
      serviceName: 'payments',
      level: env.LOG_LEVEL,
      nodeEnv: env.NODE_ENV,
    });
  const db =
    overrides.db ??
    (await connectPaymentsDb({
      uri: env.MONGODB_URI,
      dbName: env.MONGODB_DB,
      transactions: env.MONGODB_TRANSACTIONS,
    }));
  const trading = new ServiceClient({
    serviceName: 'payments',
    internalSecret: env.INTERNAL_HMAC_SECRET,
    timeoutMs: env.SERVICE_REQUEST_TIMEOUT_MS,
    maxRetries: env.SERVICE_MAX_RETRIES,
  });
  const providers = createProviderRegistry(env);
  const router = createPaymentsRouter({
    env,
    logger,
    db,
    providers,
    trading,
  });

  const { app, metrics } = createServiceApp({
    env,
    logger,
    corsOrigins: loaded.corsOrigins,
    routes: router,
    rawBodyMatcher: (path) => path.startsWith('/api/v1/payments/webhooks/'),
    readiness: [{ name: 'mongodb', check: () => mongoReadiness(db.connection) }],
  });

  let bus: RedisEventBus | undefined;
  let relay: OutboxRelay | undefined;
  if (env.ENABLE_OUTBOX_RELAY) {
    if (!env.REDIS_URL) {
      logger.warn('outbox relay enabled without REDIS_URL; payment events will remain queued');
    } else {
      bus = new RedisEventBus({ redisUrl: env.REDIS_URL, logger });
      relay = new OutboxRelay({
        model: db.outbox,
        publisher: bus,
        logger,
      });
      void relay.start();
    }
  }

  return {
    app,
    env,
    logger,
    db,
    metrics,
    close: async () => {
      relay?.stop();
      await bus?.close();
      await db.close();
    },
  };
}

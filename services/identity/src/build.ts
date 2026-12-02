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
import { identityEnvSchema, type IdentityEnv } from './config.js';
import { connectIdentityDb, type IdentityDb } from './db.js';
import { createIdentityRouter } from './router.js';

export interface IdentityService {
  app: Express;
  env: BaseEnv & IdentityEnv;
  logger: Logger;
  db: IdentityDb;
  metrics: ServiceMetrics;
  close: () => Promise<void>;
}

export async function buildIdentityService(
  overrides: { env?: BaseEnv & IdentityEnv; logger?: Logger; db?: IdentityDb } = {},
): Promise<IdentityService> {
  const loaded = overrides.env
    ? {
        env: overrides.env,
        corsOrigins: overrides.env.CORS_ORIGINS.split(',').map((v) => v.trim()),
      }
    : loadConfig('identity', identityEnvSchema);
  const env = loaded.env as BaseEnv & IdentityEnv;
  const logger =
    overrides.logger ??
    createLogger({
      serviceName: 'identity',
      level: env.LOG_LEVEL,
      nodeEnv: env.NODE_ENV,
    });
  const db =
    overrides.db ??
    (await connectIdentityDb({
      uri: env.MONGODB_URI,
      dbName: env.MONGODB_DB,
      transactions: env.MONGODB_TRANSACTIONS,
    }));
  const notifications = env.NOTIFICATIONS_SERVICE_URL
    ? new ServiceClient({
        serviceName: 'identity',
        internalSecret: env.INTERNAL_HMAC_SECRET,
        timeoutMs: env.SERVICE_REQUEST_TIMEOUT_MS,
        maxRetries: env.SERVICE_MAX_RETRIES,
      })
    : undefined;
  const router = createIdentityRouter({
    env,
    logger,
    db,
    ...(notifications ? { notifications } : {}),
  });
  const { app, metrics } = createServiceApp({
    env,
    logger,
    corsOrigins: loaded.corsOrigins,
    routes: router,
    readiness: [{ name: 'mongodb', check: () => mongoReadiness(db.connection) }],
  });

  let bus: RedisEventBus | undefined;
  let relay: OutboxRelay | undefined;
  if (env.ENABLE_OUTBOX_RELAY) {
    if (!env.REDIS_URL) {
      logger.warn('outbox relay enabled without REDIS_URL; events will remain queued');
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

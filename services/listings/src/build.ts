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
import { listingsEnvSchema, type ListingsEnv } from './config.js';
import { connectListingsDb, type ListingsDb } from './db.js';
import type { ListingsRuntime } from './http.js';
import { createListingsRouter } from './router.js';
import { buildStorage } from './storage.js';

export interface ListingsService {
  app: Express;
  env: BaseEnv & ListingsEnv;
  logger: Logger;
  db: ListingsDb;
  metrics: ServiceMetrics;
  close: () => Promise<void>;
}

export async function buildListingsService(
  overrides: { env?: BaseEnv & ListingsEnv; logger?: Logger } = {},
): Promise<ListingsService> {
  const loaded = overrides.env
    ? {
        env: overrides.env,
        corsOrigins: overrides.env.CORS_ORIGINS.split(',').map((v) => v.trim()),
      }
    : loadConfig('listings', listingsEnvSchema);
  const env = loaded.env as BaseEnv & ListingsEnv;
  const logger =
    overrides.logger ??
    createLogger({ serviceName: 'listings', level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV });
  const db = await connectListingsDb({
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB,
    transactions: env.MONGODB_TRANSACTIONS,
  });
  const storage = buildStorage(env);
  const identity = new ServiceClient({
    serviceName: 'listings',
    internalSecret: env.INTERNAL_HMAC_SECRET,
    timeoutMs: env.SERVICE_REQUEST_TIMEOUT_MS,
    maxRetries: env.SERVICE_MAX_RETRIES,
  });
  const trading = new ServiceClient({
    serviceName: 'listings',
    internalSecret: env.INTERNAL_HMAC_SECRET,
    timeoutMs: env.SERVICE_REQUEST_TIMEOUT_MS,
    maxRetries: env.SERVICE_MAX_RETRIES,
  });
  const runtime: ListingsRuntime = { env, logger, db, storage, identity, trading };
  const { app, metrics } = createServiceApp({
    env,
    logger,
    corsOrigins: loaded.corsOrigins,
    routes: createListingsRouter(runtime),
    maxRequestBytes: env.UPLOAD_MAX_BYTES,
    readiness: [
      { name: 'mongodb', check: () => mongoReadiness(db.connection) },
      {
        name: 'storage',
        check: async () => {
          try {
            await storage.publicUrl('healthcheck.jpg');
            return true;
          } catch {
            return false;
          }
        },
      },
    ],
  });

  let bus: RedisEventBus | undefined;
  let relay: OutboxRelay | undefined;
  if (env.ENABLE_OUTBOX_RELAY && env.REDIS_URL) {
    bus = new RedisEventBus({ redisUrl: env.REDIS_URL, logger });
    relay = new OutboxRelay({ model: db.outbox, publisher: bus, logger });
    void relay.start();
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

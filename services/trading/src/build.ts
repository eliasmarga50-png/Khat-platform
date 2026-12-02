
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
import { tradingEnvSchema, type TradingEnv } from './config.js';
import { connectTradingDb, type TradingDb } from './db.js';
import type { TradingRuntime } from './http.js';
import { createNegotiationRouter } from './negotiations.js';
import { createOrderRouter } from './orders.js';
import { Router } from 'express';

export interface TradingService {
  app: Express;
  env: BaseEnv & TradingEnv;
  logger: Logger;
  db: TradingDb;
  metrics: ServiceMetrics;
  close: () => Promise<void>;
}

export async function buildTradingService(
  overrides: { env?: BaseEnv & TradingEnv; logger?: Logger; db?: TradingDb } = {},
): Promise<TradingService> {
  const loaded = overrides.env
    ? {
        env: overrides.env,
        corsOrigins: overrides.env.CORS_ORIGINS.split(',')
          .map((value) => value.trim())
          .filter(Boolean),
      }
    : loadConfig('trading', tradingEnvSchema);

  const env = loaded.env as BaseEnv & TradingEnv;

  const logger =
    overrides.logger ??
    createLogger({
      serviceName: 'trading',
      level: env.LOG_LEVEL,
      nodeEnv: env.NODE_ENV,
    });

  const db =
    overrides.db ??
    (await connectTradingDb({
      uri: env.MONGODB_URI,
      dbName: env.MONGODB_DB,
      transactions: env.MONGODB_TRANSACTIONS,
    }));

  const clientOptions = {
    serviceName: 'trading',
    internalSecret: env.INTERNAL_HMAC_SECRET,
    timeoutMs: env.SERVICE_REQUEST_TIMEOUT_MS,
    maxRetries: env.SERVICE_MAX_RETRIES,
  };

  const identity = new ServiceClient(clientOptions);
  const listings = new ServiceClient(clientOptions);
  const payments = new ServiceClient(clientOptions);

  const runtime: TradingRuntime = {
    env,
    logger,
    db,
    identity,
    listings,
    payments,
  };

  const routes = Router();

  routes.use(createNegotiationRouter(runtime));
  routes.use(createOrderRouter(runtime));

  const { app, metrics } = createServiceApp({
    env,
    logger,
    corsOrigins: loaded.corsOrigins,
    routes,
    readiness: [
      {
        name: 'mongodb',
        check: () => mongoReadiness(db.connection),
      },
    ],
  });

  let bus: RedisEventBus | undefined;
  let relay: OutboxRelay | undefined;
  let relayTask: Promise<void> | undefined;

  if (env.ENABLE_OUTBOX_RELAY) {
    if (!env.REDIS_URL) {
      logger.warn(
        'outbox relay is enabled but REDIS_URL is unset; events will remain queued',
      );
    } else {
      bus = new RedisEventBus({
        redisUrl: env.REDIS_URL,
        logger,
      });

      relay = new OutboxRelay({
        model: db.outbox,
        publisher: bus,
        logger,
      });

      relayTask = relay.start();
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
      await relayTask;
      await bus?.close();
      await db.close();
    },
  };
}

import type { Express } from 'express';
import type { Logger } from 'pino';
import {
  ServiceClient,
  createLogger,
  createServiceApp,
  loadConfig,
  mongoReadiness,
  type BaseEnv,
  type ServiceMetrics,
} from '@khat/platform';
import { createEmailAdapter, createSmsAdapter, type EmailAdapter, type SmsAdapter } from './channels.js';
import { notificationsEnvSchema, type NotificationsEnv } from './config.js';
import { connectNotificationsDb, type NotificationsDb } from './db.js';
import type { NotificationRuntime } from './processor.js';
import { createNotificationsRouter } from './router.js';
import { startNotificationWorkers, type NotificationWorkers } from './workers.js';

export interface NotificationsService {
  app: Express;
  env: BaseEnv & NotificationsEnv;
  logger: Logger;
  db: NotificationsDb;
  runtime: NotificationRuntime;
  metrics: ServiceMetrics;
  close: () => Promise<void>;
}

export async function buildNotificationsService(
  overrides: {
    env?: BaseEnv & NotificationsEnv;
    logger?: Logger;
    db?: NotificationsDb;
    email?: EmailAdapter;
    sms?: SmsAdapter;
  } = {},
): Promise<NotificationsService> {
  const loaded = overrides.env
    ? {
        env: overrides.env,
        corsOrigins: overrides.env.CORS_ORIGINS.split(',').map((v) => v.trim()),
      }
    : loadConfig('notifications', notificationsEnvSchema);
  const env = loaded.env as BaseEnv & NotificationsEnv;
  const logger =
    overrides.logger ??
    createLogger({
      serviceName: 'notifications',
      level: env.LOG_LEVEL,
      nodeEnv: env.NODE_ENV,
    });
  const db =
    overrides.db ??
    (await connectNotificationsDb({
      uri: env.MONGODB_URI,
      dbName: env.MONGODB_DB,
      transactions: env.MONGODB_TRANSACTIONS,
    }));

  const clientOptions = {
    serviceName: 'notifications',
    internalSecret: env.INTERNAL_HMAC_SECRET,
    timeoutMs: env.SERVICE_REQUEST_TIMEOUT_MS,
    maxRetries: env.SERVICE_MAX_RETRIES,
  };

  const runtime: NotificationRuntime = {
    env,
    logger,
    db,
    identity: new ServiceClient(clientOptions),
    listings: new ServiceClient(clientOptions),
    trading: new ServiceClient(clientOptions),
    email: overrides.email ?? createEmailAdapter(env, logger),
    sms: overrides.sms ?? createSmsAdapter(env, logger),
  };

  let workers: NotificationWorkers | undefined;
  if (env.ENABLE_BACKGROUND_WORKERS) {
    if (!env.REDIS_URL) {
      logger.warn('background workers enabled without REDIS_URL; queue/stream workers will not start');
    } else {
      workers = await startNotificationWorkers(runtime);
    }
  }

  const router = createNotificationsRouter(runtime);
  const { app, metrics } = createServiceApp({
    env,
    logger,
    corsOrigins: loaded.corsOrigins,
    routes: router,
    readiness: [{ name: 'mongodb', check: () => mongoReadiness(db.connection) }],
  });

  return {
    app,
    env,
    logger,
    db,
    runtime,
    metrics,
    close: async () => {
      await workers?.close();
      await db.close();
    },
  };
}

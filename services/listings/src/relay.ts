import { OutboxRelay, RedisEventBus, createLogger, loadConfig } from '@khat/platform';
import { listingsEnvSchema } from './config.js';
import { connectListingsDb } from './db.js';

async function main(): Promise<void> {
  const { env } = loadConfig('listings-relay', listingsEnvSchema);
  const logger = createLogger({
    serviceName: 'listings-relay',
    level: env.LOG_LEVEL,
    nodeEnv: env.NODE_ENV,
  });
  if (!env.REDIS_URL) throw new Error('REDIS_URL is required for the outbox relay');
  const db = await connectListingsDb({
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB,
    transactions: env.MONGODB_TRANSACTIONS,
  });
  const bus = new RedisEventBus({ redisUrl: env.REDIS_URL, logger });
  const relay = new OutboxRelay({ model: db.outbox, publisher: bus, logger });
  const controller = new AbortController();
  process.once('SIGTERM', () => controller.abort());
  process.once('SIGINT', () => controller.abort());
  await relay.start(controller.signal);
  await bus.close();
  await db.close();
}

main().catch((error: unknown) => {
  console.error('listings relay failed', error);
  process.exit(1);
});

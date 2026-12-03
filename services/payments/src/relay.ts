import { OutboxRelay, RedisEventBus, createLogger, loadConfig } from '@khat/platform';
import { paymentsEnvSchema } from './config.js';
import { connectPaymentsDb } from './db.js';

async function main(): Promise<void> {
  const { env } = loadConfig('payments-relay', paymentsEnvSchema);
  if (!env.REDIS_URL) throw new Error('REDIS_URL is required for payments relay');
  const logger = createLogger({ serviceName: 'payments-relay', level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV });
  const db = await connectPaymentsDb({
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB,
    transactions: env.MONGODB_TRANSACTIONS,
  });
  const bus = new RedisEventBus({ redisUrl: env.REDIS_URL, logger });
  const relay = new OutboxRelay({ model: db.outbox, publisher: bus, logger });
  await relay.start();
}

main().catch((error: unknown) => {
  console.error('payments relay failed', error);
  process.exit(1);
});

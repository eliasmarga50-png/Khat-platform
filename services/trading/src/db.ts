import {
  connectMongo,
  createAuditModel,
  createIdempotencyModel,
  createOutboxModel,
  type MongoHandle,
} from '@khat/platform';
import { createTradingModels, type TradingModels } from './models.js';

export interface TradingDb extends MongoHandle {
  models: TradingModels;
  audit: ReturnType<typeof createAuditModel>;
  outbox: ReturnType<typeof createOutboxModel>;
  idempotency: ReturnType<typeof createIdempotencyModel>;
}

export async function connectTradingDb(config: {
  uri: string;
  dbName: string;
  transactions: boolean;
}): Promise<TradingDb> {
  const handle = await connectMongo({
    uri: config.uri,
    dbName: config.dbName,
    serviceName: 'trading',
    transactions: config.transactions,
  });
  return {
    ...handle,
    models: createTradingModels(handle.connection),
    audit: createAuditModel(handle.connection),
    outbox: createOutboxModel(handle.connection),
    idempotency: createIdempotencyModel(handle.connection),
  };
}

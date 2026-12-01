import {
  connectMongo,
  createAuditModel,
  createIdempotencyModel,
  createOutboxModel,
  type MongoHandle,
} from '@khat/platform';
import { createListingModels, type ListingModels } from './models.js';

export interface ListingsDb extends MongoHandle {
  models: ListingModels;
  audit: ReturnType<typeof createAuditModel>;
  outbox: ReturnType<typeof createOutboxModel>;
  idempotency: ReturnType<typeof createIdempotencyModel>;
}

export async function connectListingsDb(config: {
  uri: string;
  dbName: string;
  transactions: boolean;
}): Promise<ListingsDb> {
  const handle = await connectMongo({
    uri: config.uri,
    dbName: config.dbName,
    serviceName: 'listings',
    transactions: config.transactions,
  });
  return {
    ...handle,
    models: createListingModels(handle.connection),
    audit: createAuditModel(handle.connection),
    outbox: createOutboxModel(handle.connection),
    idempotency: createIdempotencyModel(handle.connection),
  };
}

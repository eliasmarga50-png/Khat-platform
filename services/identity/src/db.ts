import {
  connectMongo,
  createAuditModel,
  createOutboxModel,
  type MongoHandle,
} from '@khat/platform';
import { createIdentityModels, type IdentityModels } from './models.js';

export interface IdentityDb extends MongoHandle {
  models: IdentityModels;
  audit: ReturnType<typeof createAuditModel>;
  outbox: ReturnType<typeof createOutboxModel>;
}

export async function connectIdentityDb(config: {
  uri: string;
  dbName: string;
  transactions: boolean;
}): Promise<IdentityDb> {
  const handle = await connectMongo({
    uri: config.uri,
    dbName: config.dbName,
    serviceName: 'identity',
    transactions: config.transactions,
  });
  return {
    ...handle,
    models: createIdentityModels(handle.connection),
    audit: createAuditModel(handle.connection),
    outbox: createOutboxModel(handle.connection),
  };
}

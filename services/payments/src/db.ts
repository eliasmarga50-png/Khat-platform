import type { Connection } from 'mongoose';
import {
  connectMongo,
  createAuditModel,
  createIdempotencyModel,
  createOutboxModel,
  type AuditModel,
  type IdempotencyModel,
  type OutboxModel,
} from '@khat/platform';
import { createPaymentModels, type PaymentModels } from './models.js';

export interface PaymentsDb {
  connection: Connection;
  transactionsEnabled: boolean;
  models: PaymentModels;
  audit: AuditModel;
  outbox: OutboxModel;
  idempotency: IdempotencyModel;
  close: () => Promise<void>;
}

export async function connectPaymentsDb(input: {
  uri: string;
  dbName: string;
  transactions: boolean;
}): Promise<PaymentsDb> {
  const mongo = await connectMongo({
    serviceName: 'payments',
    uri: input.uri,
    dbName: input.dbName,
    transactions: input.transactions,
  });
  const models = createPaymentModels(mongo.connection);
  const audit = createAuditModel(mongo.connection);
  const outbox = createOutboxModel(mongo.connection);
  const idempotency = createIdempotencyModel(mongo.connection);
  await Promise.all([
    models.PaymentIntent.syncIndexes(),
    models.WebhookEvent.syncIndexes(),
    audit.syncIndexes(),
    outbox.syncIndexes(),
    idempotency.syncIndexes(),
  ]);
  return {
    connection: mongo.connection,
    transactionsEnabled: mongo.transactionsEnabled,
    models,
    audit,
    outbox,
    idempotency,
    close: mongo.close,
  };
}

import mongoose, { type ClientSession, type Connection } from 'mongoose';

export interface MongoOptions {
  uri: string;
  dbName?: string;
  serviceName: string;
  transactions?: boolean;
}

export function supportsMongoTransactions(hello: { setName?: unknown; msg?: string }): boolean {
  return Boolean(hello.setName) || hello.msg === 'isdbgrid';
}

export interface MongoHandle {
  connection: Connection;
  transactionsEnabled: boolean;
  close: () => Promise<void>;
}

export async function connectMongo(options: MongoOptions): Promise<MongoHandle> {
  const connection = mongoose.createConnection(options.uri, {
    dbName: options.dbName,
    maxPoolSize: 20,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 8000,
    socketTimeoutMS: 45_000,
    appName: options.serviceName,
    autoIndex: process.env.NODE_ENV !== 'production',
  });
  connection.on('disconnected', () => {
    // The process logger records health state; drivers reconnect automatically.
  });
  try {
    await connection.asPromise();
    if (options.transactions) {
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (!supportsMongoTransactions(hello)) {
        throw new Error(
          `${options.serviceName}: MongoDB transactions are enabled, but the server is not a replica set or sharded cluster`,
        );
      }
    }
  } catch (error) {
    await connection.close().catch(() => undefined);
    throw error;
  }
  return {
    connection,
    transactionsEnabled: options.transactions ?? false,
    close: async () => {
      await connection.close(false);
    },
  };
}

export async function mongoReadiness(connection: Connection): Promise<boolean> {
  if (connection.readyState !== 1 || !connection.db) return false;
  await connection.db.admin().ping();
  return true;
}

/**
 * Runs a unit of work in a MongoDB transaction when explicitly enabled.
 * Production deployments must use a replica set and MONGODB_TRANSACTIONS=true.
 */
export async function withTransaction<T>(
  connection: Connection,
  enabled: boolean,
  work: (session: ClientSession | null) => Promise<T>,
): Promise<T> {
  if (!enabled) return work(null);
  const session = await connection.startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(
      async () => {
        result = await work(session);
      },
      { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
    );
    return result as T;
  } finally {
    await session.endSession();
  }
}

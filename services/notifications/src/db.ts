import type { Connection } from 'mongoose';
import {
    connectMongo,
    createAuditModel,
    type AuditModel,
} from '@khat/platform';
import { createNotificationModels, type NotificationModels } from './models.js';

export interface NotificationsDb {
    connection: Connection;
    transactionsEnabled: boolean;
    models: NotificationModels;
    audit: AuditModel;
    close: () => Promise<void>;
}

export async function connectNotificationsDb(input: {
    uri: string;
    dbName: string;
    transactions: boolean;
}): Promise<NotificationsDb> {
    const mongo = await connectMongo({
        serviceName: 'notifications',
        uri: input.uri,
        dbName: input.dbName,
        transactions: input.transactions,
    });
    const models = createNotificationModels(mongo.connection);
    const audit = createAuditModel(mongo.connection);
    await Promise.all([
        models.Notification.syncIndexes(),
        models.Preference.syncIndexes(),
        models.Delivery.syncIndexes(),
        models.ProcessedEvent.syncIndexes(),
        audit.syncIndexes(),
    ]);
    return {
        connection: mongo.connection,
        transactionsEnabled: mongo.transactionsEnabled,
        models,
        audit,
        close: mongo.close,
    };
}


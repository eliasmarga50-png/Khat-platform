import { Queue, Worker } from 'bullmq';
import {
  DurableEventConsumer,
  QUEUE_NAMES,
  RedisEventBus,
  closeQueueConnection,
  connectionOptions,
  createQueueConnection,
} from '@khat/platform';
import {
  deliverNotificationJob,
  handleDomainEvent,
  runScheduledExpiryScan,
  type NotificationRuntime,
} from './processor.js';

export interface NotificationWorkers {
  enqueueDelivery: (deliveryId: string) => Promise<void>;
  close: () => Promise<void>;
}

export async function startNotificationWorkers(
  runtime: NotificationRuntime,
): Promise<NotificationWorkers> {
  const redisUrl = runtime.env.REDIS_URL;
  if (!redisUrl) {
    throw new Error('REDIS_URL is required when ENABLE_BACKGROUND_WORKERS is true');
  }

  const queueConn = createQueueConnection(redisUrl);
  const workerConn = createQueueConnection(redisUrl);
  const dlqBus = new RedisEventBus({ redisUrl, logger: runtime.logger });

  const deliveryQueue = new Queue<{ deliveryId: string }>(QUEUE_NAMES.NOTIFICATION_DELIVERY, {
    connection: connectionOptions(redisUrl),
    defaultJobOptions: {
      attempts: runtime.env.DELIVERY_MAX_ATTEMPTS,
      backoff: {
        type: 'exponential',
        delay: runtime.env.DELIVERY_BACKOFF_MS,
      },
      removeOnComplete: 500,
      removeOnFail: 1000,
    },
  });

  const scheduledQueue = new Queue(QUEUE_NAMES.SCHEDULED_JOBS, {
    connection: connectionOptions(redisUrl),
  });

  runtime.enqueueDelivery = async (deliveryId: string) => {
    await deliveryQueue.add('deliver', { deliveryId }, { jobId: `delivery-${deliveryId}` });
  };

  runtime.publishDeadLetter = async (delivery, reason) => {
    runtime.logger.error(
      { deliveryId: delivery._id.toString(), channel: delivery.channel, reason },
      'notification delivery moved to dead-letter state',
    );
  };

  const deliveryWorker = new Worker<{ deliveryId: string }>(
    QUEUE_NAMES.NOTIFICATION_DELIVERY,
    async (job) => {
      await deliverNotificationJob(runtime, job.data.deliveryId);
    },
    { connection: workerConn, concurrency: 10 },
  );

  const scheduledWorker = new Worker(
    QUEUE_NAMES.SCHEDULED_JOBS,
    async (job) => {
      if (job.name === 'expiry-scan') {
        await runScheduledExpiryScan(runtime);
      }
    },
    { connection: queueConn, concurrency: 1 },
  );

  await scheduledQueue.upsertJobScheduler(
    'khat-expiry-scan',
    { every: runtime.env.EXPIRY_SCAN_INTERVAL_MS },
    { name: 'expiry-scan', data: {} },
  );

  const eventConsumer = new DurableEventConsumer({
    redisUrl,
    group: 'notifications',
    consumerName: `notifications-${process.pid}`,
    logger: runtime.logger,
    handler: async (event) => {
      await handleDomainEvent(runtime, event);
    },
  });
  void eventConsumer.start();

  return {
    enqueueDelivery: runtime.enqueueDelivery,
    close: async () => {
      await eventConsumer.stop();
      await deliveryWorker.close();
      await scheduledWorker.close();
      await deliveryQueue.close();
      await scheduledQueue.close();
      await dlqBus.close();
      await closeQueueConnection(workerConn);
      await closeQueueConnection(queueConn);
    },
  };
}

import { Redis } from 'ioredis';
import type { ConnectionOptions } from 'bullmq';

export const QUEUE_NAMES = {
  NOTIFICATION_DELIVERY: 'notification-delivery',
  SCHEDULED_JOBS: 'scheduled-jobs',
} as const;

export function createQueueConnection(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectTimeout: 5000,
  });
}

export function connectionOptions(redisUrl: string): ConnectionOptions {
  const parsed = new URL(redisUrl);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
    username: parsed.username || undefined,
    password: parsed.password || undefined,
    ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}

export async function closeQueueConnection(connection: Redis): Promise<void> {
  await connection.quit().catch(() => connection.disconnect());
}

import { z } from 'zod';

const bool = z
    .union([z.boolean(), z.string()])
    .transform((value) =>
        typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
    );

export const notificationsEnvSchema = z.object({
    MONGODB_URI: z.string().min(1),
    MONGODB_DB: z.string().default('khat_notifications'),
    JWT_PUBLIC_KEY: z.string().min(32),
    INTERNAL_HMAC_SECRET: z.string().min(32),
    IDENTITY_SERVICE_URL: z.string().url(),
    LISTINGS_SERVICE_URL: z.string().url(),
    TRADING_SERVICE_URL: z.string().url(),
    EMAIL_DRIVER: z.enum(['log', 'webhook']).default('log'),
    EMAIL_WEBHOOK_URL: z.string().url().optional(),
    EMAIL_API_KEY: z.string().optional(),
    EMAIL_FROM: z.string().default('noreply@khat-trade.local'),
    SMS_DRIVER: z.enum(['log', 'webhook']).default('log'),
    SMS_WEBHOOK_URL: z.string().url().optional(),
    SMS_API_KEY: z.string().optional(),
    SMS_SENDER_ID: z.string().default('KhatTrade'),
    DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
    DELIVERY_BACKOFF_MS: z.coerce.number().int().min(100).max(300_000).default(5000),
    EXPIRY_SCAN_INTERVAL_MS: z.coerce.number().int().min(5000).max(3_600_000).default(60_000),
    ENABLE_BACKGROUND_WORKERS: bool.default(true),
});

export type NotificationsEnv = z.infer<typeof notificationsEnvSchema>;


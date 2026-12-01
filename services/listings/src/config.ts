import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );

export const listingsEnvSchema = z.object({
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().default('khat_listings'),
  JWT_PUBLIC_KEY: z.string().min(32),
  INTERNAL_HMAC_SECRET: z.string().min(32),
  KHAT_FRESHNESS_WINDOW_HOURS: z.coerce.number().min(1).max(168).default(48),
  EXPIRY_ALERT_THRESHOLDS_HOURS: z
    .string()
    .default('12,6,1')
    .transform((value) =>
      value
        .split(',')
        .map((entry) => Number(entry.trim()))
        .filter((entry) => Number.isFinite(entry) && entry > 0)
        .sort((a, b) => b - a),
    ),
  RESERVATION_ENABLED: bool.default(true),
  UPLOAD_MAX_BYTES: z.coerce.number().int().min(20_000).max(10_000_000).default(5_000_000),
  UPLOAD_ALLOWED_CONTENT_TYPES: z
    .string()
    .default('image/jpeg,image/png,image/webp')
    .transform((value) => value.split(',').map((entry) => entry.trim())),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  LOCAL_STORAGE_DIR: z.string().default('.local/uploads'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_PUBLIC_BASE_URL: z.string().url().optional(),
  S3_FORCE_PATH_STYLE: bool.default(false),
  TRADING_SERVICE_URL: z.string().url(),
  IDENTITY_SERVICE_URL: z.string().url(),
  ENABLE_OUTBOX_RELAY: bool.default(true),
});

export type ListingsEnv = z.infer<typeof listingsEnvSchema>;

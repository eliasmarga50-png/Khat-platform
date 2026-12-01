import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );

export const gatewayEnvSchema = z.object({
  IDENTITY_SERVICE_URL: z.string().url(),
  LISTINGS_SERVICE_URL: z.string().url(),
  TRADING_SERVICE_URL: z.string().url(),
  PAYMENTS_SERVICE_URL: z.string().url(),
  NOTIFICATIONS_SERVICE_URL: z.string().url(),
  JWT_PUBLIC_KEY: z.string().min(32),
  INTERNAL_HMAC_SECRET: z.string().min(32),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(10).max(10_000).default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(3).max(100).default(15),
  WRITE_RATE_LIMIT_MAX: z.coerce.number().int().min(10).max(5000).default(90),
  PROXY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(15_000),
  MAX_UPLOAD_BYTES: z.coerce.number().int().min(100_000).max(20_000_000).default(5_500_000),
  REQUIRE_REDIS_RATE_LIMIT: bool.default(false),
});

export type GatewayEnv = z.infer<typeof gatewayEnvSchema>;

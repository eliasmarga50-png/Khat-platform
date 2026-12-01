import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );

export const identityEnvSchema = z.object({
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().default('khat_identity'),
  JWT_PRIVATE_KEY: z.string().min(32),
  JWT_PUBLIC_KEY: z.string().min(32),
  INTERNAL_HMAC_SECRET: z.string().min(32),
  REFRESH_COOKIE_NAME: z.string().default('khat_refresh'),
  COOKIE_SECURE: bool.optional(),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  COOKIE_DOMAIN: z.string().optional(),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
  MAX_LOGIN_ATTEMPTS: z.coerce.number().int().min(3).max(50).default(10),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  SESSION_ABSOLUTE_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  NOTIFICATIONS_SERVICE_URL: z.string().url().optional(),
  DEV_RETURN_RESET_TOKEN: bool.default(false),
  ENABLE_OUTBOX_RELAY: bool.default(true),
});

export type IdentityEnv = z.infer<typeof identityEnvSchema>;

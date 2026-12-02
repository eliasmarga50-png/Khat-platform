import { z } from 'zod';
import { config as loadDotenv } from 'dotenv';

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('service'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  MONGODB_URI: z.string().min(1).optional(),
  MONGODB_TRANSACTIONS: booleanFromEnv.default(false),
  REDIS_URL: z.string().url().optional(),
  JWT_PUBLIC_KEY: z.string().min(32).optional(),
  JWT_PRIVATE_KEY: z.string().min(32).optional(),
  JWT_ISSUER: z.string().default('khat-trade'),
  JWT_AUDIENCE: z.string().default('khat-api'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  INTERNAL_HMAC_SECRET: z.string().min(32).optional(),
  TRUST_PROXY: z.string().default('loopback'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  WEB_APP_URL: z.string().url().default('http://localhost:5173'),
  PUBLIC_API_URL: z.string().url().default('http://localhost:4000'),
  METRICS_TOKEN: z.string().min(16).optional(),
  ERROR_REPORTING_WEBHOOK_URL: z.string().url().optional(),
  SERVICE_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(5000),
  SERVICE_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  STRICT_STARTUP: booleanFromEnv.default(true),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

export interface LoadedConfig<T> {
  env: BaseEnv & T;
  corsOrigins: string[];
}

function normalizePem(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value.includes('BEGIN')) return value.replace(/\\n/g, '\n');
  try {
    return Buffer.from(value, 'base64').toString('utf8');
  } catch {
    return value;
  }
}

/** Loads and validates configuration once at process start. Fail fast, never log values. */
export function loadConfig<T extends z.ZodRawShape>(
  serviceName: string,
  extra: z.ZodObject<T> = z.object({}) as unknown as z.ZodObject<T>,
): LoadedConfig<z.infer<z.ZodObject<T>>> {
  if (process.env.NODE_ENV !== 'test') {
    loadDotenv({ quiet: true });
  }
  const schema = baseEnvSchema.and(extra);
  const result = schema.safeParse({
    ...process.env,
    SERVICE_NAME: process.env.SERVICE_NAME ?? serviceName,
  });
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Invalid configuration for ${serviceName}: ${fields}`);
  }
  const env = result.data as BaseEnv & z.infer<z.ZodObject<T>>;
  env.JWT_PUBLIC_KEY = normalizePem(env.JWT_PUBLIC_KEY);
  env.JWT_PRIVATE_KEY = normalizePem(env.JWT_PRIVATE_KEY);
  if (env.NODE_ENV === 'production') {
    if (!env.JWT_PUBLIC_KEY || !env.INTERNAL_HMAC_SECRET) {
      throw new Error(
        `${serviceName}: JWT_PUBLIC_KEY and INTERNAL_HMAC_SECRET are required in production`,
      );
    }
    if (env.CORS_ORIGINS === '*' || env.CORS_ORIGINS.includes('*')) {
      throw new Error(`${serviceName}: wildcard CORS is not permitted in production`);
    }
  }
  return {
    env,
    corsOrigins: env.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  };
}

export function requireEnv<T>(value: T | undefined, name: string): T {
  if (value === undefined || value === null || value === '') {
    throw new Error(`Missing required configuration: ${name}`);
  }
  return value;
}

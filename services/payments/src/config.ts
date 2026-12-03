import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );

const csv = z.string().transform((value) =>
  value
    .split(',')
    .map((entry) => entry.trim().toUpperCase())
    .filter(Boolean),
);

export const paymentsEnvSchema = z.object({
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().default('khat_payments'),
  JWT_PUBLIC_KEY: z.string().min(32),
  INTERNAL_HMAC_SECRET: z.string().min(32),
  TRADING_SERVICE_URL: z.string().url(),
  PAYMENT_MODE: z.enum(['SANDBOX', 'PRODUCTION']).default('SANDBOX'),
  PAYMENT_INTENT_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  PAYMENT_MAX_RETRY_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  PAYMENT_ALLOW_SANDBOX_SIMULATION: bool.default(true),

  PAYMENTS_FARMER_TO_EXPORTER_REQUIRED: bool.default(false),
  PAYMENTS_FARMER_TO_EXPORTER_PROVIDERS: csv.default('CHAPA,TELEBIRR'),
  PAYMENTS_FARMER_TO_EXPORTER_CURRENCIES: csv.default('ETB'),

  PAYMENTS_EXPORTER_TO_BUYER_REQUIRED: bool.default(false),
  PAYMENTS_EXPORTER_TO_BUYER_PROVIDERS: csv.default('CHAPA,TELEBIRR'),
  PAYMENTS_EXPORTER_TO_BUYER_CURRENCIES: csv.default('ETB'),

  CHAPA_ENABLED: bool.default(true),
  CHAPA_SECRET_KEY: z.string().optional(),
  CHAPA_WEBHOOK_SECRET: z.string().optional(),
  CHAPA_BASE_URL: z.string().url().default('https://api.chapa.co/v1'),
  CHAPA_CURRENCIES: csv.default('ETB'),
  CHAPA_REFUNDS_SUPPORTED: bool.default(false),

  TELEBIRR_ENABLED: bool.default(true),
  TELEBIRR_APP_ID: z.string().optional(),
  TELEBIRR_APP_KEY: z.string().optional(),
  TELEBIRR_SHORT_CODE: z.string().optional(),
  TELEBIRR_PUBLIC_KEY: z.string().optional(),
  TELEBIRR_PRIVATE_KEY: z.string().optional(),
  TELEBIRR_WEBHOOK_SECRET: z.string().optional(),
  TELEBIRR_BASE_URL: z.string().url().default('https://developerportal.ethiotelebirr.et/apiaccess/payment/gateway'),
  TELEBIRR_CURRENCIES: csv.default('ETB'),
  TELEBIRR_REFUNDS_SUPPORTED: bool.default(false),

  ENABLE_OUTBOX_RELAY: bool.default(true),
});

export type PaymentsEnv = z.infer<typeof paymentsEnvSchema>;

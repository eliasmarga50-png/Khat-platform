import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );
const csv = z.string().transform((value) => value.split(',').map((entry) => entry.trim()).filter(Boolean));

export const tradingEnvSchema = z.object({
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().default('khat_trading'),
  JWT_PUBLIC_KEY: z.string().min(32),
  INTERNAL_HMAC_SECRET: z.string().min(32),
  NEGOTIATION_TTL_HOURS: z.coerce.number().min(1).max(720).default(72),
  LOCAL_TRADE_CURRENCY: z.string().regex(/^[A-Z]{3}$/).default('ETB'),
  PAYMENTS_FARMER_TO_EXPORTER_REQUIRED: bool.default(false),
  PAYMENTS_EXPORTER_TO_BUYER_REQUIRED: bool.default(false),
  PAYMENT_ALLOWED_PROVIDERS: csv.default('CHAPA,TELEBIRR'),
  PAYMENT_SUPPORTED_CURRENCIES: csv.default('ETB'),
  ALLOW_PARTY_CANCEL_BEFORE_READY: bool.default(true),
  LISTINGS_SERVICE_URL: z.string().url(),
  IDENTITY_SERVICE_URL: z.string().url(),
  PAYMENTS_SERVICE_URL: z.string().url(),
  ENABLE_OUTBOX_RELAY: bool.default(true),
  ENABLE_PAYMENT_CONSUMER: bool.default(true),
});

export type TradingEnv = z.infer<typeof tradingEnvSchema>;

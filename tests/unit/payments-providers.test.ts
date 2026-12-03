import { createHmac, createSign, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PaymentsEnv } from '../../services/payments/src/config.js';
import { ChapaAdapter } from '../../services/payments/src/providers/chapa.js';
import { TelebirrAdapter } from '../../services/payments/src/providers/telebirr.js';
import { createProviderRegistry } from '../../services/payments/src/providers/index.js';

function basePaymentsEnv(overrides: Partial<PaymentsEnv> = {}): PaymentsEnv {
  return {
    MONGODB_URI: 'mongodb://127.0.0.1:27017/khat_payments',
    MONGODB_DB: 'khat_payments',
    JWT_PUBLIC_KEY: 'test-public-key-placeholder-at-least-32-chars',
    INTERNAL_HMAC_SECRET: 'test-internal-secret-at-least-32-chars',
    TRADING_SERVICE_URL: 'http://127.0.0.1:4003',
    PAYMENT_MODE: 'SANDBOX',
    PAYMENT_INTENT_TTL_MINUTES: 60,
    PAYMENT_MAX_RETRY_ATTEMPTS: 3,
    PAYMENT_ALLOW_SANDBOX_SIMULATION: true,
    PAYMENTS_FARMER_TO_EXPORTER_REQUIRED: false,
    PAYMENTS_FARMER_TO_EXPORTER_PROVIDERS: ['CHAPA', 'TELEBIRR'],
    PAYMENTS_FARMER_TO_EXPORTER_CURRENCIES: ['ETB'],
    PAYMENTS_EXPORTER_TO_BUYER_REQUIRED: true,
    PAYMENTS_EXPORTER_TO_BUYER_PROVIDERS: ['CHAPA'],
    PAYMENTS_EXPORTER_TO_BUYER_CURRENCIES: ['ETB', 'USD'],
    CHAPA_ENABLED: true,
    CHAPA_WEBHOOK_SECRET: 'chapa-webhook-secret-123',
    CHAPA_BASE_URL: 'https://api.chapa.co/v1',
    CHAPA_CURRENCIES: ['ETB'],
    CHAPA_REFUNDS_SUPPORTED: false,
    TELEBIRR_ENABLED: true,
    TELEBIRR_WEBHOOK_SECRET: 'telebirr-webhook-secret-123',
    TELEBIRR_BASE_URL: 'https://developerportal.ethiotelebirr.et/apiaccess/payment/gateway',
    TELEBIRR_CURRENCIES: ['ETB'],
    TELEBIRR_REFUNDS_SUPPORTED: false,
    ENABLE_OUTBOX_RELAY: false,
    ...overrides,
  };
}

describe('Payment Providers (Chapa & Telebirr) and Stage Policies', () => {
  it('verifies Chapa HMAC-SHA256 webhooks and rejects tampered payloads', async () => {
    const adapter = new ChapaAdapter(basePaymentsEnv());
    const payload = JSON.stringify({
      tx_ref: 'PAY-CHP-20261203-ABCD1234',
      reference: 'chapa-tx-999',
      status: 'success',
      amount: '560.00',
      currency: 'ETB',
    });
    const rawBody = Buffer.from(payload, 'utf8');
    const sig = createHmac('sha256', 'chapa-webhook-secret-123').update(rawBody).digest('hex');

    const ok = await adapter.parseAndVerifyWebhook({
      rawBody,
      headers: { 'x-chapa-signature': sig },
    });
    expect(ok.verified).toBe(true);
    expect(ok.evidence?.status).toBe('SUCCEEDED');
    expect(ok.evidence?.amountMinor).toBe(56_000);

    const bad = await adapter.parseAndVerifyWebhook({
      rawBody,
      headers: { 'x-chapa-signature': '0'.repeat(64) },
    });
    expect(bad.verified).toBe(false);
    expect(bad.evidence).toBeNull();
  });

  it('verifies Telebirr RSA-SHA256 webhooks and simulates sandbox initiation', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const adapter = new TelebirrAdapter(
      basePaymentsEnv({ TELEBIRR_PUBLIC_KEY: publicKey, TELEBIRR_WEBHOOK_SECRET: undefined }),
    );
    const init = await adapter.initiate({
      reference: 'PAY-TLB-20261203-11223344',
      amountMinor: 25_000,
      currency: 'ETB',
      description: 'Khat purchase',
      payerId: '507f1f77bcf86cd799439011',
      payeeId: '507f1f77bcf86cd799439012',
      callbackUrl: 'http://localhost:4000/api/v1/payments/webhooks/telebirr',
    });
    expect(init.status).toBe('PENDING');
    expect(init.checkoutUrl).toContain('PAY-TLB-20261203-11223344');

    const rawBody = Buffer.from(
      JSON.stringify({
        merch_order_id: 'PAY-TLB-20261203-11223344',
        payment_order_id: 'tlb-999',
        trade_status: 'COMPLETED',
        total_amount: '250.00',
        trans_currency: 'ETB',
      }),
      'utf8',
    );
    const signer = createSign('RSA-SHA256');
    signer.update(rawBody);
    const rsaSig = signer.sign(privateKey, 'base64');

    const verified = await adapter.parseAndVerifyWebhook({
      rawBody,
      headers: { 'x-telebirr-signature': rsaSig },
    });
    expect(verified.verified).toBe(true);
    expect(verified.evidence?.status).toBe('SUCCEEDED');
    expect(verified.evidence?.amountMinor).toBe(25_000);
  });

  it('exposes separate stage payment policies and honest provider capability flags', () => {
    const registry = createProviderRegistry(basePaymentsEnv());
    const config = registry.configView();
    expect(config.policies).toHaveLength(2);
    expect(registry.policyForStage('FARMER_TO_EXPORTER').required).toBe(false);
    expect(registry.policyForStage('EXPORTER_TO_BUYER').required).toBe(true);
    expect(registry.policyForStage('EXPORTER_TO_BUYER').allowedProviders).toEqual(['CHAPA']);
    expect(config.providers.every((p) => p.refundsSupported === false)).toBe(true);
    expect(config.providers.every((p) => p.warnings.length > 0)).toBe(true);
  });
});

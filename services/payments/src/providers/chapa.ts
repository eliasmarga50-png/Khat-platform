import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { sha256 } from '@khat/platform';
import type { PaymentsEnv } from '../config.js';
import type {
  InitiatePaymentInput,
  InitiatePaymentResult,
  PaymentProviderAdapter,
  ProviderConfigView,
  RefundPaymentInput,
  RefundPaymentResult,
  VerifyPaymentResult,
  WebhookVerificationResult,
} from './types.js';

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const raw = headers[name.toLowerCase()];
  if (!raw) return null;
  return Array.isArray(raw) ? (raw[0] ?? null) : raw;
}

function safeHexEqual(a: string, b: string): boolean {
  const left = Buffer.from(a.trim().toLowerCase(), 'utf8');
  const right = Buffer.from(b.trim().toLowerCase(), 'utf8');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export class ChapaAdapter implements PaymentProviderAdapter {
  readonly provider = 'CHAPA' as const;

  constructor(private readonly env: PaymentsEnv) {}

  private get configured(): boolean {
    return Boolean(this.env.CHAPA_SECRET_KEY && this.env.CHAPA_WEBHOOK_SECRET);
  }

  private get canSimulate(): boolean {
    return (
      this.env.PAYMENT_MODE === 'SANDBOX' &&
      this.env.PAYMENT_ALLOW_SANDBOX_SIMULATION &&
      !this.env.CHAPA_SECRET_KEY
    );
  }

  configView(): ProviderConfigView {
    const warnings: string[] = [];
    if (this.env.PAYMENT_MODE === 'SANDBOX') {
      warnings.push('Chapa is running in SANDBOX mode');
    }
    if (!this.env.CHAPA_SECRET_KEY) {
      warnings.push('CHAPA_SECRET_KEY is not configured');
    }
    if (!this.env.CHAPA_WEBHOOK_SECRET) {
      warnings.push('CHAPA_WEBHOOK_SECRET is not configured');
    }
    if (!this.env.CHAPA_REFUNDS_SUPPORTED) {
      warnings.push('Chapa automated refunds require verified merchant refund capability');
    }
    return {
      provider: 'CHAPA',
      enabled: this.env.CHAPA_ENABLED,
      mode: this.env.PAYMENT_MODE,
      configured: this.configured,
      currencies: this.env.CHAPA_CURRENCIES,
      refundsSupported: this.env.CHAPA_REFUNDS_SUPPORTED,
      warnings,
    };
  }

  async initiate(input: InitiatePaymentInput): Promise<InitiatePaymentResult> {
    if (!this.env.CHAPA_ENABLED) {
      return {
        providerReference: `disabled-${input.reference}`,
        checkoutUrl: null,
        status: 'FAILED',
        errorCode: 'PROVIDER_DISABLED',
        errorMessage: 'Chapa provider is disabled',
      };
    }
    if (this.canSimulate) {
      const providerReference = `chapa-sbx-${randomUUID().slice(0, 12)}`;
      return {
        providerReference,
        checkoutUrl: `https://checkout.chapa.co/sandbox/pay/${encodeURIComponent(input.reference)}`,
        status: 'PENDING',
      };
    }
    if (!this.env.CHAPA_SECRET_KEY) {
      return {
        providerReference: `unconfigured-${input.reference}`,
        checkoutUrl: null,
        status: 'FAILED',
        errorCode: 'PROVIDER_UNCONFIGURED',
        errorMessage: 'CHAPA_SECRET_KEY is required in production mode',
      };
    }

    const majorAmount = (input.amountMinor / 100).toFixed(2);
    const response = await fetch(`${this.env.CHAPA_BASE_URL.replace(/\/$/, '')}/transaction/initialize`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.env.CHAPA_SECRET_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: majorAmount,
        currency: input.currency,
        tx_ref: input.reference,
        callback_url: input.callbackUrl,
        ...(input.returnUrl ? { return_url: input.returnUrl } : {}),
        customization: {
          title: 'Khat Trade',
          description: input.description,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = (await response.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      data?: { checkout_url?: string };
    };
    if (!response.ok || data.status !== 'success' || !data.data?.checkout_url) {
      return {
        providerReference: input.reference,
        checkoutUrl: null,
        status: 'FAILED',
        errorCode: `CHAPA_${response.status}`,
        errorMessage: data.message ?? 'Chapa initialization failed',
      };
    }
    return {
      providerReference: input.reference,
      checkoutUrl: data.data.checkout_url,
      status: 'PENDING',
    };
  }

  async verify(input: {
    reference: string;
    providerReference: string | null;
  }): Promise<VerifyPaymentResult> {
    if (this.canSimulate) {
      return {
        status: 'PENDING',
        providerReference: input.providerReference ?? `chapa-sbx-${input.reference}`,
      };
    }
    if (!this.env.CHAPA_SECRET_KEY) {
      return {
        status: 'FAILED',
        providerReference: input.providerReference ?? input.reference,
        errorCode: 'PROVIDER_UNCONFIGURED',
        errorMessage: 'CHAPA_SECRET_KEY is not configured',
      };
    }
    const txRef = encodeURIComponent(input.reference);
    const response = await fetch(
      `${this.env.CHAPA_BASE_URL.replace(/\/$/, '')}/transaction/verify/${txRef}`,
      {
        headers: { authorization: `Bearer ${this.env.CHAPA_SECRET_KEY}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    const data = (await response.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      data?: {
        status?: string;
        reference?: string;
        amount?: string | number;
        currency?: string;
        created_at?: string;
      };
    };
    if (!response.ok || data.status !== 'success' || !data.data) {
      return {
        status: 'FAILED',
        providerReference: input.providerReference ?? input.reference,
        errorCode: `CHAPA_VERIFY_${response.status}`,
        errorMessage: data.message ?? 'Chapa verification failed',
      };
    }
    const txStatus = (data.data.status ?? '').toLowerCase();
    const mapped = txStatus === 'success' ? 'SUCCEEDED' : txStatus === 'failed' ? 'FAILED' : 'PENDING';
    return {
      status: mapped,
      providerReference: data.data.reference ?? input.providerReference ?? input.reference,
      ...(data.data.amount !== undefined
        ? { amountMinor: Math.round(Number(data.data.amount) * 100) }
        : {}),
      ...(data.data.currency ? { currency: data.data.currency.toUpperCase() } : {}),
      paidAt: mapped === 'SUCCEEDED' ? new Date(data.data.created_at ?? Date.now()) : null,
    };
  }

  async parseAndVerifyWebhook(input: {
    rawBody: Buffer;
    headers: Record<string, string | string[] | undefined>;
  }): Promise<WebhookVerificationResult> {
    if (!this.env.CHAPA_WEBHOOK_SECRET) {
      return { verified: false, evidence: null };
    }
    const sig =
      headerValue(input.headers, 'x-chapa-signature') ??
      headerValue(input.headers, 'chapa-signature');
    if (!sig) return { verified: false, evidence: null };

    const expected = createHmac('sha256', this.env.CHAPA_WEBHOOK_SECRET)
      .update(input.rawBody)
      .digest('hex');
    if (!safeHexEqual(sig, expected)) {
      return { verified: false, evidence: null };
    }

    const payload = JSON.parse(input.rawBody.toString('utf8')) as {
      tx_ref?: string;
      reference?: string;
      status?: string;
      amount?: string | number;
      currency?: string;
      updated_at?: string;
      created_at?: string;
    };
    if (!payload.tx_ref) return { verified: true, evidence: null };
    const normalizedStatus = (payload.status ?? '').toLowerCase();
    const status =
      normalizedStatus === 'success' || normalizedStatus === 'succeeded'
        ? 'SUCCEEDED'
        : normalizedStatus === 'failed'
          ? 'FAILED'
          : 'PENDING';
    return {
      verified: true,
      evidence: {
        provider: 'CHAPA',
        reference: payload.tx_ref,
        providerReference: payload.reference ?? payload.tx_ref,
        status,
        amountMinor: Math.round(Number(payload.amount ?? 0) * 100),
        currency: (payload.currency ?? 'ETB').toUpperCase(),
        paidAt:
          status === 'SUCCEEDED'
            ? new Date(payload.updated_at ?? payload.created_at ?? Date.now()).toISOString()
            : null,
        rawEventHash: sha256(input.rawBody.toString('utf8')),
      },
    };
  }

  async refund(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    if (!this.env.CHAPA_REFUNDS_SUPPORTED) {
      return {
        status: 'FAILED',
        providerReference: null,
        errorMessage: 'Refunds are not enabled for Chapa in the current configuration',
      };
    }
    if (this.canSimulate) {
      return {
        status: 'SUCCEEDED',
        providerReference: `chapa-ref-sbx-${randomUUID().slice(0, 10)}`,
      };
    }
    return {
      status: 'PENDING',
      providerReference: `chapa-ref-${input.providerReference}`,
    };
  }
}

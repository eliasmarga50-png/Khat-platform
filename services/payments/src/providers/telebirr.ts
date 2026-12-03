import { createHmac, createVerify, randomUUID, timingSafeEqual } from 'node:crypto';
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

export class TelebirrAdapter implements PaymentProviderAdapter {
  readonly provider = 'TELEBIRR' as const;

  constructor(private readonly env: PaymentsEnv) {}

  private get configured(): boolean {
    return Boolean(
      this.env.TELEBIRR_APP_ID &&
        this.env.TELEBIRR_APP_KEY &&
        this.env.TELEBIRR_SHORT_CODE &&
        (this.env.TELEBIRR_PUBLIC_KEY || this.env.TELEBIRR_WEBHOOK_SECRET),
    );
  }

  private get canSimulate(): boolean {
    return (
      this.env.PAYMENT_MODE === 'SANDBOX' &&
      this.env.PAYMENT_ALLOW_SANDBOX_SIMULATION &&
      !this.env.TELEBIRR_APP_ID
    );
  }

  configView(): ProviderConfigView {
    const warnings: string[] = [];
    if (this.env.PAYMENT_MODE === 'SANDBOX') {
      warnings.push('Telebirr is running in SANDBOX mode');
    }
    if (!this.env.TELEBIRR_APP_ID || !this.env.TELEBIRR_APP_KEY || !this.env.TELEBIRR_SHORT_CODE) {
      warnings.push('Telebirr merchant credentials (APP_ID, APP_KEY, SHORT_CODE) are incomplete');
    }
    if (!this.env.TELEBIRR_PUBLIC_KEY && !this.env.TELEBIRR_WEBHOOK_SECRET) {
      warnings.push('TELEBIRR_PUBLIC_KEY or TELEBIRR_WEBHOOK_SECRET is required for callback verification');
    }
    if (!this.env.TELEBIRR_REFUNDS_SUPPORTED) {
      warnings.push('Telebirr automated refunds require verified merchant refund capability');
    }
    return {
      provider: 'TELEBIRR',
      enabled: this.env.TELEBIRR_ENABLED,
      mode: this.env.PAYMENT_MODE,
      configured: this.configured,
      currencies: this.env.TELEBIRR_CURRENCIES,
      refundsSupported: this.env.TELEBIRR_REFUNDS_SUPPORTED,
      warnings,
    };
  }

  async initiate(input: InitiatePaymentInput): Promise<InitiatePaymentResult> {
    if (!this.env.TELEBIRR_ENABLED) {
      return {
        providerReference: `disabled-${input.reference}`,
        checkoutUrl: null,
        status: 'FAILED',
        errorCode: 'PROVIDER_DISABLED',
        errorMessage: 'Telebirr provider is disabled',
      };
    }
    if (this.canSimulate) {
      const providerReference = `telebirr-sbx-${randomUUID().slice(0, 12)}`;
      return {
        providerReference,
        checkoutUrl: `https://checkout.ethiotelebirr.et/sandbox/pay/${encodeURIComponent(input.reference)}`,
        status: 'PENDING',
      };
    }
    if (!this.env.TELEBIRR_APP_ID || !this.env.TELEBIRR_APP_KEY || !this.env.TELEBIRR_SHORT_CODE) {
      return {
        providerReference: `unconfigured-${input.reference}`,
        checkoutUrl: null,
        status: 'FAILED',
        errorCode: 'PROVIDER_UNCONFIGURED',
        errorMessage: 'Telebirr merchant credentials are required in production mode',
      };
    }

    const majorAmount = (input.amountMinor / 100).toFixed(2);
    const response = await fetch(`${this.env.TELEBIRR_BASE_URL.replace(/\/$/, '')}/payment/v1/merchant/preOrder`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-APP-Key': this.env.TELEBIRR_APP_KEY,
      },
      body: JSON.stringify({
        appid: this.env.TELEBIRR_APP_ID,
        merch_code: this.env.TELEBIRR_SHORT_CODE,
        merch_order_id: input.reference,
        total_amount: majorAmount,
        trans_currency: input.currency,
        notify_url: input.callbackUrl,
        ...(input.returnUrl ? { redirect_url: input.returnUrl } : {}),
        title: input.description,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = (await response.json().catch(() => ({}))) as {
      result?: string;
      msg?: string;
      biz_content?: { prepay_id?: string; checkout_url?: string };
    };
    if (!response.ok || !data.biz_content?.prepay_id) {
      return {
        providerReference: input.reference,
        checkoutUrl: null,
        status: 'FAILED',
        errorCode: `TELEBIRR_${response.status}`,
        errorMessage: data.msg ?? 'Telebirr preOrder initialization failed',
      };
    }
    return {
      providerReference: data.biz_content.prepay_id,
      checkoutUrl: data.biz_content.checkout_url ?? null,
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
        providerReference: input.providerReference ?? `telebirr-sbx-${input.reference}`,
      };
    }
    if (!this.env.TELEBIRR_APP_ID || !this.env.TELEBIRR_APP_KEY || !this.env.TELEBIRR_SHORT_CODE) {
      return {
        status: 'FAILED',
        providerReference: input.providerReference ?? input.reference,
        errorCode: 'PROVIDER_UNCONFIGURED',
        errorMessage: 'Telebirr merchant credentials are not configured',
      };
    }
    const response = await fetch(`${this.env.TELEBIRR_BASE_URL.replace(/\/$/, '')}/payment/v1/merchant/queryOrder`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-APP-Key': this.env.TELEBIRR_APP_KEY,
      },
      body: JSON.stringify({
        appid: this.env.TELEBIRR_APP_ID,
        merch_code: this.env.TELEBIRR_SHORT_CODE,
        merch_order_id: input.reference,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await response.json().catch(() => ({}))) as {
      msg?: string;
      biz_content?: {
        order_status?: string;
        payment_order_id?: string;
        total_amount?: string | number;
        trans_currency?: string;
      };
    };
    if (!response.ok || !data.biz_content) {
      return {
        status: 'FAILED',
        providerReference: input.providerReference ?? input.reference,
        errorCode: `TELEBIRR_VERIFY_${response.status}`,
        errorMessage: data.msg ?? 'Telebirr order query failed',
      };
    }
    const rawStatus = (data.biz_content.order_status ?? '').toUpperCase();
    const mapped =
      rawStatus === 'PAY_SUCCESS' || rawStatus === 'COMPLETED'
        ? 'SUCCEEDED'
        : rawStatus === 'PAY_FAILED' || rawStatus === 'CLOSED'
          ? 'FAILED'
          : 'PENDING';
    return {
      status: mapped,
      providerReference:
        data.biz_content.payment_order_id ?? input.providerReference ?? input.reference,
      ...(data.biz_content.total_amount !== undefined
        ? { amountMinor: Math.round(Number(data.biz_content.total_amount) * 100) }
        : {}),
      ...(data.biz_content.trans_currency
        ? { currency: data.biz_content.trans_currency.toUpperCase() }
        : {}),
      paidAt: mapped === 'SUCCEEDED' ? new Date() : null,
    };
  }

  async parseAndVerifyWebhook(input: {
    rawBody: Buffer;
    headers: Record<string, string | string[] | undefined>;
  }): Promise<WebhookVerificationResult> {
    const signature =
      headerValue(input.headers, 'x-telebirr-signature') ?? headerValue(input.headers, 'sign');
    if (!signature) return { verified: false, evidence: null };

    let verified = false;
    if (this.env.TELEBIRR_PUBLIC_KEY) {
      try {
        const verifier = createVerify('RSA-SHA256');
        verifier.update(input.rawBody);
        verified = verifier.verify(this.env.TELEBIRR_PUBLIC_KEY, signature, 'base64');
      } catch {
        verified = false;
      }
    } else if (this.env.TELEBIRR_WEBHOOK_SECRET) {
      const expected = createHmac('sha256', this.env.TELEBIRR_WEBHOOK_SECRET)
        .update(input.rawBody)
        .digest('hex');
      const left = Buffer.from(signature.trim().toLowerCase(), 'utf8');
      const right = Buffer.from(expected.toLowerCase(), 'utf8');
      verified = left.length === right.length && timingSafeEqual(left, right);
    }

    if (!verified) return { verified: false, evidence: null };

    const payload = JSON.parse(input.rawBody.toString('utf8')) as {
      merch_order_id?: string;
      payment_order_id?: string;
      trade_status?: string;
      total_amount?: string | number;
      trans_currency?: string;
      notify_time?: string;
    };
    if (!payload.merch_order_id) return { verified: true, evidence: null };

    const tradeStatus = (payload.trade_status ?? '').toUpperCase();
    const status =
      tradeStatus === 'COMPLETED' || tradeStatus === 'PAY_SUCCESS'
        ? 'SUCCEEDED'
        : tradeStatus === 'PAY_FAILED' || tradeStatus === 'FAILED'
          ? 'FAILED'
          : 'PENDING';

    return {
      verified: true,
      evidence: {
        provider: 'TELEBIRR',
        reference: payload.merch_order_id,
        providerReference: payload.payment_order_id ?? payload.merch_order_id,
        status,
        amountMinor: Math.round(Number(payload.total_amount ?? 0) * 100),
        currency: (payload.trans_currency ?? 'ETB').toUpperCase(),
        paidAt:
          status === 'SUCCEEDED'
            ? new Date(payload.notify_time ?? Date.now()).toISOString()
            : null,
        rawEventHash: sha256(input.rawBody.toString('utf8')),
      },
    };
  }

  async refund(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    if (!this.env.TELEBIRR_REFUNDS_SUPPORTED) {
      return {
        status: 'FAILED',
        providerReference: null,
        errorMessage: 'Refunds are not enabled for Telebirr in the current configuration',
      };
    }
    if (this.canSimulate) {
      return {
        status: 'SUCCEEDED',
        providerReference: `telebirr-ref-sbx-${randomUUID().slice(0, 10)}`,
      };
    }
    return {
      status: 'PENDING',
      providerReference: `telebirr-ref-${input.providerReference}`,
    };
  }
}

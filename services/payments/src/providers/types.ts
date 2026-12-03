import type { z } from 'zod';
import type { CallbackEvidence, PaymentProvider, providerConfigViewSchema } from '@khat/contracts';

export type ProviderConfigView = z.infer<typeof providerConfigViewSchema>;

export interface InitiatePaymentInput {
  reference: string;
  amountMinor: number;
  currency: string;
  description: string;
  payerId: string;
  payeeId: string;
  returnUrl?: string;
  callbackUrl: string;
}

export interface InitiatePaymentResult {
  providerReference: string;
  checkoutUrl: string | null;
  status: 'INITIATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED';
  errorCode?: string;
  errorMessage?: string;
}

export interface VerifyPaymentResult {
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  providerReference: string;
  amountMinor?: number;
  currency?: string;
  paidAt?: Date | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface WebhookVerificationResult {
  verified: boolean;
  evidence: CallbackEvidence | null;
}

export interface RefundPaymentInput {
  reference: string;
  providerReference: string;
  amountMinor: number;
  currency: string;
  reason: string;
}

export interface RefundPaymentResult {
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  providerReference: string | null;
  errorMessage?: string;
}

export interface PaymentProviderAdapter {
  readonly provider: PaymentProvider;
  configView(): ProviderConfigView;
  initiate(input: InitiatePaymentInput): Promise<InitiatePaymentResult>;
  verify(input: { reference: string; providerReference: string | null }): Promise<VerifyPaymentResult>;
  parseAndVerifyWebhook(input: {
    rawBody: Buffer;
    headers: Record<string, string | string[] | undefined>;
  }): Promise<WebhookVerificationResult>;
  refund(input: RefundPaymentInput): Promise<RefundPaymentResult>;
}

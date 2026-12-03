import type { PaymentConfigView, PaymentProvider, TransactionStage } from '@khat/contracts';
import type { PaymentsEnv } from '../config.js';
import { ChapaAdapter } from './chapa.js';
import { TelebirrAdapter } from './telebirr.js';
import type { PaymentProviderAdapter } from './types.js';

export type { PaymentProviderAdapter } from './types.js';

export interface ProviderRegistry {
  get(provider: PaymentProvider): PaymentProviderAdapter;
  all(): PaymentProviderAdapter[];
  configView(): PaymentConfigView;
  policyForStage(stage: TransactionStage): PaymentConfigView['policies'][number];
}

function filterProviders(values: string[]): PaymentProvider[] {
  return values.filter(
    (value): value is PaymentProvider => value === 'CHAPA' || value === 'TELEBIRR',
  );
}

export function createProviderRegistry(env: PaymentsEnv): ProviderRegistry {
  const adapters: Record<PaymentProvider, PaymentProviderAdapter> = {
    CHAPA: new ChapaAdapter(env),
    TELEBIRR: new TelebirrAdapter(env),
  };

  const policies: PaymentConfigView['policies'] = [
    {
      stage: 'FARMER_TO_EXPORTER',
      required: env.PAYMENTS_FARMER_TO_EXPORTER_REQUIRED,
      payerRole: 'EXPORTER',
      payeeRole: 'FARMER_REP',
      allowedProviders: filterProviders(env.PAYMENTS_FARMER_TO_EXPORTER_PROVIDERS),
      currencies: env.PAYMENTS_FARMER_TO_EXPORTER_CURRENCIES,
    },
    {
      stage: 'EXPORTER_TO_BUYER',
      required: env.PAYMENTS_EXPORTER_TO_BUYER_REQUIRED,
      payerRole: 'BUYER',
      payeeRole: 'EXPORTER',
      allowedProviders: filterProviders(env.PAYMENTS_EXPORTER_TO_BUYER_PROVIDERS),
      currencies: env.PAYMENTS_EXPORTER_TO_BUYER_CURRENCIES,
    },
  ];

  return {
    get(provider) {
      return adapters[provider];
    },
    all() {
      return [adapters.CHAPA, adapters.TELEBIRR];
    },
    policyForStage(stage) {
      return policies.find((policy) => policy.stage === stage) ?? policies[0]!;
    },
    configView() {
      return {
        policies,
        providers: [adapters.CHAPA.configView(), adapters.TELEBIRR.configView()],
        notes: [
          `Active payment mode: ${env.PAYMENT_MODE}`,
          'Actual provider credentials, account approval, supported currencies, and refund capabilities must be verified before enabling production settlement.',
        ],
      };
    },
  };
}

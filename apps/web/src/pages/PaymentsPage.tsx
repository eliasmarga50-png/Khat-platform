import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { PaymentConfigView, PaymentIntentView } from '@khat/contracts';
import { normalizeApiError } from '../api/client.ts';
import { paymentsApi } from '../api/payments.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { DataTable } from '../components/ui/Table.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function PaymentsPage() {
  const { pushToast } = useToast();
  const [rows, setRows] = useState<PaymentIntentView[]>([]);
  const [config, setConfig] = useState<PaymentConfigView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, cfg] = await Promise.all([paymentsApi.listPayments(), paymentsApi.getConfig()]);
      setRows(list.items);
      setConfig(cfg);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRefresh = async (id: string) => {
    try {
      await paymentsApi.refreshPayment(id);
      pushToast({ variant: 'success', title: 'Payment status refreshed' });
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Refresh failed', description: normalizeApiError(err).message });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Payments</h1>
        <p className="text-sm text-slate-600">Track Chapa and Telebirr payment intents and stage policies</p>
      </div>

      {config && (
        <Card title="Stage Payment Policies & Provider Capabilities">
          <div className="grid gap-4 sm:grid-cols-2">
            {config.policies.map((p) => (
              <div key={p.stage} className="rounded-lg border border-slate-200 p-3 text-xs">
                <p className="font-semibold text-slate-900">{p.stage}</p>
                <p className="mt-1 text-slate-600">
                  Required: {p.required ? 'Yes' : 'Optional'} | Providers: {p.allowedProviders.join(', ')} | Currencies:{' '}
                  {p.currencies.join(', ')}
                </p>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card title="Payment Transactions">
        <DataTable
          loading={loading}
          error={error}
          onRetry={() => void load()}
          rows={rows}
          rowKey={(r) => r.id}
          emptyTitle="No payments yet"
          emptyDescription="Initiated order payments will appear here."
          columns={[
            { key: 'ref', header: 'Reference', render: (r) => r.reference },
            { key: 'provider', header: 'Provider', render: (r) => r.provider },
            {
              key: 'amount',
              header: 'Amount',
              render: (r) => `${(r.amountMinor / 100).toFixed(2)} ${r.currency}`,
            },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <Badge tone={r.status === 'SUCCEEDED' ? 'success' : r.status === 'FAILED' ? 'danger' : 'info'}>
                  {r.status}
                </Badge>
              ),
            },
            {
              key: 'actions',
              header: '',
              render: (r) => (
                <Button variant="ghost" size="sm" onClick={() => void handleRefresh(r.id)}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}
